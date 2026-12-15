import type { ReactNode } from 'react';

/**
 * One part of the Settings page: a heading the page's contents link to, the settings, and a
 * line that says, politely, whether the last change was saved.
 */
export function SettingsSection({
  id,
  title,
  description,
  notice,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  notice: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-heading`} id={id} className="scroll-mt-6">
      <h2 id={`${id}-heading`} className="text-base font-semibold">
        {title}
      </h2>
      {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      <div className="mt-4 rounded-xl border p-4">{children}</div>
      <p role="status" className="mt-2 min-h-5 text-sm text-muted-foreground">
        {notice}
      </p>
    </section>
  );
}
