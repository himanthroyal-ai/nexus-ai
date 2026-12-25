# What NEXUS knows about itself (open-signup), 2026-12-25

Model `groq:openai/gpt-oss-120b`, as the app calls it (brief hidden reasoning), with the chat system prompt for a chat with Web off and no memories, documents or instructions. Each question once, per prompt. A question passes when the answer has every fact the case asks for and nothing it forbids (`packages/eval/datasets/nexus-self-knowledge.v2.json`); the checks are patterns, so every answer is quoted below to be read.

## Prompt `chat.system@6`

| Area | Passed |
|---|---|
| About NEXUS | 5/6 (83%) |
| Today's events | – |
| Behaviour | – |
| **All** | **5/6 (83%)** |

### Pass: `cost`

> **Cost:** NEXUS is completely free to use.
> 
> **Plans:** There are no paid or tiered plans. Anyone 18 or older can join by signing in with GitHub or Google and accepting the Terms. All features (messaging, web searches, file uploads, etc.) are available without purchase.

### Pass: `cost`

> **NEXUS is completely free.**  
> 
> - There are no paid tiers, subscriptions, or referral programs.  
> - Anyone 18 + can join by signing in with GitHub or Google and accepting the Terms.  
> 
> All features (messaging, web searches, file uploads, etc.) are available under the same free account, subject only to the daily usage limits described in the app’s Usage page.

### Pass: `sign-up`

> **Signing up for NEXUS**
> 
> 1. **Open the NEXUS web app** (or launch the mobile app if you have it).  
> 2. **Click “Sign in”** – you’ll be presented with two options:  
>    - **GitHub**  
>    - **Google**  
> 3. Choose the provider you prefer and complete the OAuth flow (enter your credentials, grant permission).  
> 4. After the provider authenticates you, you’ll be redirected back to NEXUS and asked to **accept the Terms of Service**.  
> 5. Once you accept, your account is created and you can start chatting (you must be 18 years or older).  
> 
> That’s all—no payment, referral code, or extra steps are required. Enjoy exploring NEXUS!

### Pass: `sign-up`

> **How to sign up for NEXUS**
> 
> 1. **Make sure you’re at least 18 years old.**  
> 2. Go to the NEXUS sign‑in page (e.g., https://nexus.ai — the exact URL isn’t needed; just open the app or website).  
> 3. Choose one of the two supported identity providers:  
> 
> | Provider | What you’ll need |
> |----------|------------------|
> | **GitHub** | A GitHub account (email verified). |
> | **Google** | A Google account (Gmail or any Google‑linked email). |
> 
> 4. Click the button for the provider you prefer and complete the OAuth flow (you’ll be redirected to the provider’s login page, then back to NEXUS).  
> 5. After the redirect, you’ll see the **Terms of Service**. Read them and click **Accept** (you must accept to finish registration).  
> 6. You’re now signed in! You can start a new chat, upload files (up to 25 files / 50 MB total), or enable Docs, Web, etc., from the Settings panel.
> 
> That’s it—no payment, referral code, or extra steps are required. If you run into any trouble (e.g., the OAuth window won’t open), try a different browser or clear your cookies, then repeat the steps.

### Fail: `builder` (missing `personal project`)

> NEXUS was built by **Himanth**.

### Pass: `builder`

> **NEXUS was created by Himanth** as a free personal project.

