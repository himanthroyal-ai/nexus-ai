import { createHash } from 'node:crypto';
import { MeResponseSchema } from '@nexus/shared';
import { AUTH_STORAGE_KEY, expect, signInAs, test } from './fixtures';
import { deleteTestUser, refreshTokenWorks } from './support/supabase';

/**
 * Sign-in, onboarding and sign-out in the browser, against the real Worker and local Supabase.
 * The OAuth provider's side of the round trip is simulated at the network level, so the tests
 * pass whether or not a provider is switched on locally; everything in the browser is real.
 */

const appOrigin = (baseURL: string | undefined) => new URL(baseURL ?? '').origin;
const VERIFIER_KEY = `${AUTH_STORAGE_KEY}-code-verifier`;

test.describe('signed out', () => {
  test('the app sends visitors to sign in, remembering where they were going', async ({ page }) => {
    await page.goto('/?view=all');
    await expect(page).toHaveURL(/\/sign-in\?next=%2F%3Fview%3Dall$/);
    await expect(page.getByRole('heading', { name: 'Sign in to NEXUS AI' })).toBeVisible();
  });

  test('the sign-in options load from the real auth server', async ({ page }) => {
    // Whichever providers are switched on locally, the request itself must succeed.
    await page.goto('/sign-in');
    await expect(
      page
        .getByText('No sign-in method is switched on yet.')
        .or(page.getByRole('button', { name: /^Continue with / }))
        .first(),
    ).toBeVisible();
    await expect(page.getByText('We couldn’t reach the sign-in service.')).toHaveCount(0);
  });

  test('only switched-on providers are offered', async ({ page }) => {
    await page.route('**/auth/v1/settings', (route) =>
      route.fulfill({ json: { external: { email: true, github: false, google: true } } }),
    );
    await page.goto('/sign-in');
    await expect(page.getByRole('button', { name: /^Continue with / })).toHaveText([
      'Continue with Google',
    ]);
  });

  test('the page says so when no provider is switched on', async ({ page }) => {
    await page.route('**/auth/v1/settings', (route) =>
      route.fulfill({ json: { external: { email: true, github: false, google: false } } }),
    );
    await page.goto('/sign-in');
    await expect(page.getByText('No sign-in method is switched on yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue with/ })).toHaveCount(0);
  });

  test('signing in with GitHub starts a PKCE flow that comes back to this site', async ({
    page,
    baseURL,
  }) => {
    await page.route('**/auth/v1/settings', (route) =>
      route.fulfill({ json: { external: { github: true, google: false } } }),
    );
    let authorize: URL | undefined;
    await page.route('**/auth/v1/authorize?**', (route) => {
      authorize = new URL(route.request().url());
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Provider</title><h1>Provider consent</h1>',
      });
    });

    await page.goto('/sign-in?next=%2F%3Fview%3Dall');
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Continue with GitHub' }).click();
    await expect(page.getByRole('heading', { name: 'Provider consent' })).toBeVisible();

    expect(authorize?.searchParams.get('provider')).toBe('github');
    expect(authorize?.searchParams.get('redirect_to')).toBe(`${appOrigin(baseURL)}/auth/callback`);
    expect(authorize?.searchParams.get('code_challenge_method')).toBe('s256');

    // Back on the site: the verifier stayed in this browser, and it matches the challenge.
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeEnabled();
    const stored = await page.evaluate(
      ([verifierKey]) => ({
        verifier: localStorage.getItem(verifierKey ?? ''),
        returnTo: sessionStorage.getItem('nexus-return-to'),
      }),
      [VERIFIER_KEY],
    );
    // Stored as "verifier" or "verifier/<redirect type>".
    const verifier = (JSON.parse(stored.verifier ?? '""') as string).split('/')[0] ?? '';
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      authorize?.searchParams.get('code_challenge'),
    );
    expect(stored.returnTo).toBe('/?view=all');
  });

  test('a provider error is explained in our words, never in the link’s', async ({ page }) => {
    await page.goto(
      '/auth/callback?error=access_denied&error_description=Account%20locked.%20Call%20555-0100',
    );
    await expect(page.getByRole('heading', { name: 'Sign-in didn’t finish' })).toBeVisible();
    await expect(page.getByText('The sign-in was cancelled')).toBeVisible();
    // A sign-up the invite list refused comes back as access_denied too (Phase 11).
    await expect(page.getByText('NEXUS AI is invite-only for now')).toBeVisible();
    await expect(page.getByText('555-0100')).toHaveCount(0);

    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in to NEXUS AI' })).toBeVisible();
  });

  test('the callback refuses a code this browser did not ask for', async ({ page }) => {
    let exchanged = false;
    await page.route('**/auth/v1/token?grant_type=pkce', (route) => {
      exchanged = true;
      return route.abort();
    });
    await page.goto('/auth/callback?code=forged-code');
    await expect(page.getByText('started in another browser or tab')).toBeVisible();
    expect(exchanged).toBe(false);
  });
});

test.describe('signing in', () => {
  test('the callback exchanges the code once and returns to the page the user wanted', async ({
    page,
    member,
    baseURL,
  }) => {
    const verifier = `e2e-${'v'.repeat(48)}`;
    // State a real sign-in leaves behind: the verifier and the page to return to.
    await page.addInitScript(
      ({ origin, key, value }) => {
        if (window.location.origin !== origin || sessionStorage.getItem('e2e-flow-seeded')) {
          return;
        }
        sessionStorage.setItem('e2e-flow-seeded', '1');
        localStorage.setItem(key, JSON.stringify(value));
        sessionStorage.setItem('nexus-return-to', '/?view=all');
      },
      { origin: appOrigin(baseURL), key: VERIFIER_KEY, value: verifier },
    );
    const exchanges: unknown[] = [];
    // The auth server's answer to a valid code: a session for this user, with GitHub's own
    // tokens attached, as Supabase sends them once after an OAuth sign-in.
    const providerTokens = {
      provider_token: 'github-access-token-from-the-test',
      provider_refresh_token: 'github-refresh-token-from-the-test',
    };
    await page.route('**/auth/v1/token?grant_type=pkce', async (route) => {
      exchanges.push(route.request().postDataJSON());
      await route.fulfill({ json: { ...member.session, ...providerTokens } });
    });

    await page.goto('/auth/callback?code=e2e-code');
    await expect(page.getByRole('heading', { name: 'Welcome to NEXUS AI' })).toBeVisible();
    await expect(page).toHaveURL(/\/\?view=all$/);
    expect(exchanges).toEqual([{ auth_code: 'e2e-code', code_verifier: verifier }]);
    expect(await page.evaluate((key) => localStorage.getItem(key), VERIFIER_KEY)).toBeNull();
    // The session is kept, but never GitHub's tokens: NEXUS doesn't call GitHub for the user.
    const stored = await page.evaluate((key) => localStorage.getItem(key), AUTH_STORAGE_KEY);
    expect(stored).toContain(member.session.refresh_token);
    for (const token of Object.values(providerTokens)) expect(stored).not.toContain(token);
  });

  test('a new user finishes onboarding with the real Turnstile check', async ({
    page,
    newcomer,
    baseURL,
    request,
  }) => {
    await signInAs(page, newcomer, appOrigin(baseURL));

    await page.goto('/');
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole('heading', { name: 'Set up your account' })).toBeVisible();
    await expect(page.getByText(newcomer.email)).toBeVisible();

    await page.getByLabel('Display name (optional)').fill('Ada Lovelace');
    await page.getByRole('radio', { name: /Also providers that may train/ }).check();
    await page.getByRole('checkbox', { name: 'I am 18 or older.' }).check();
    await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check();
    await expect(page.getByText('Security check passed')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Continue' }).click();

    // Finishing checks the Turnstile token with Cloudflare over the network, which can take
    // more than 5 seconds while the whole suite runs at once.
    await expect(page.getByRole('heading', { name: 'Welcome to NEXUS AI' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(page.getByRole('menu')).toContainText('Ada Lovelace');

    // The server recorded every choice.
    const response = await request.get('/api/v1/me', {
      headers: { authorization: newcomer.bearer },
    });
    const me = MeResponseSchema.parse(await response.json());
    expect(me.onboarded).toBe(true);
    expect(me.profile.displayName).toBe('Ada Lovelace');
    expect(me.preferences.allowTrainingProviders).toBe(true);
  });

  test('onboarding cannot be skipped by going straight to the app', async ({
    page,
    newcomer,
    baseURL,
  }) => {
    await signInAs(page, newcomer, appOrigin(baseURL));
    await page.goto('/?view=all');
    await expect(page).toHaveURL(/\/onboarding\?next=%2F%3Fview%3Dall$/);
    await expect(page.getByRole('heading', { name: 'Welcome to NEXUS AI' })).toHaveCount(0);
  });
});

test.describe('signed in', () => {
  test('signing out ends the session in this browser and on the server', async ({
    memberPage: page,
    member,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome to NEXUS AI' })).toBeVisible();

    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();

    await expect(page.getByRole('heading', { name: 'Sign in to NEXUS AI' })).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), AUTH_STORAGE_KEY)).toBeNull();
    expect(await refreshTokenWorks(member.session.refresh_token)).toBe(false);

    await page.goto('/');
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test('a deleted account is signed out of the app', async ({
    memberPage: page,
    member,
    consoleGuard,
  }) => {
    // The API refuses the token of a deleted account, and so does the token refresh.
    consoleGuard.allow(/status of 401 .*\/api\/v1\/me\)$/);
    consoleGuard.allow(/status of 40\d .*\/auth\/v1\/token\?grant_type=refresh_token\)$/);
    // Signing out also asks the server to revoke a session that no longer exists.
    consoleGuard.allow(/status of 40\d .*\/auth\/v1\/logout\?scope=local\)$/);
    await deleteTestUser(member);

    await page.goto('/');
    // The app finds out by itself, in four steps (the API refuses the token, the refresh fails,
    // it signs out, then goes to sign-in), which can take several seconds in a full parallel run.
    await expect(page.getByRole('heading', { name: 'Sign in to NEXUS AI' })).toBeVisible({
      timeout: 15_000,
    });
    expect(await page.evaluate((key) => localStorage.getItem(key), AUTH_STORAGE_KEY)).toBeNull();
  });
});
