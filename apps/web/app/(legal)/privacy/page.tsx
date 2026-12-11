import type { Metadata } from 'next';
import { LegalDocument, LegalList, LegalSection } from '@/components/legal/legal-document';

export const metadata: Metadata = { title: 'Privacy Notice' };

export default function PrivacyPage() {
  return (
    <LegalDocument title="Privacy Notice" updated="11 December 2026">
      <LegalSection title="In short">
        <p>
          We keep what NEXUS AI needs to work for you: your account details, what you write and
          upload, and basic usage records. We don’t sell your data or use it for advertising. You
          decide whether AI providers that may train on prompts can answer you, and they never
          receive your memories or files.
        </p>
      </LegalSection>

      <LegalSection title="What we collect">
        <LegalList>
          <li>
            <strong className="font-medium text-foreground">Account:</strong> from GitHub or Google
            when you sign in: your name, email address, profile picture and account ID. We also
            record that you confirmed you are 18 or older, and when you accepted the terms.
          </li>
          <li>
            <strong className="font-medium text-foreground">Content:</strong> your conversations,
            files you upload, memories NEXUS AI keeps for you, and your settings.
          </li>
          <li>
            <strong className="font-medium text-foreground">Usage:</strong> which model answered,
            how much text it processed, and daily counts used to enforce the free limits.
          </li>
          <li>
            <strong className="font-medium text-foreground">Security:</strong> records of security
            events, such as a failed security check. Our logs don’t contain the text of your
            messages or files.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="Who processes it">
        <LegalList>
          <li>
            <strong className="font-medium text-foreground">Supabase</strong> stores your account
            and content, in Singapore.
          </li>
          <li>
            <strong className="font-medium text-foreground">Cloudflare</strong> hosts NEXUS AI, runs
            the sign-up security check (Turnstile) and some AI models. Like any website, it
            processes your IP address and browser details to deliver the service and protect it.
          </li>
          <li>
            <strong className="font-medium text-foreground">AI providers</strong> receive your
            message and the context needed to answer it. By default, only providers that don’t train
            on it answer you. If you allow it, providers whose free service may use prompts to
            improve their models, and may have people review them, can answer too; they never
            receive your memories, documents, attachments or transcripts, and they aren’t used in
            the EEA, the UK or Switzerland.
          </li>
          <li>
            <strong className="font-medium text-foreground">Web search</strong>, when you use it,
            receives your search query.
          </li>
          <li>
            <strong className="font-medium text-foreground">GitHub or Google</strong> only to sign
            you in.
          </li>
        </LegalList>
        <p>Providers may process data in other countries, often the United States.</p>
      </LegalSection>

      <LegalSection title="In your browser">
        <p>
          NEXUS AI stores your sign-in session and theme in your browser’s storage. There are no
          advertising or tracking cookies.
        </p>
      </LegalSection>

      <LegalSection title="How long we keep it">
        <p>
          Until you delete it, or delete your account. Deleting your account removes your
          conversations, files, memories and settings. Usage counts and security records are kept
          without your identity. AI providers keep data under their own policies; some keep logs for
          up to 30 days.
        </p>
      </LegalSection>

      <LegalSection title="Your choices">
        <LegalList>
          <li>See, edit and delete the memories NEXUS AI keeps, or switch memory off.</li>
          <li>Delete conversations and files.</li>
          <li>Change which AI providers may answer you.</li>
          <li>Export your data, or delete your account.</li>
        </LegalList>
        <p>
          Depending on where you live, you may have further rights, such as to access, correct or
          object to the use of your data.
        </p>
      </LegalSection>

      <LegalSection title="Children">
        <p>NEXUS AI is only for people aged 18 or older.</p>
      </LegalSection>

      <LegalSection title="Security">
        <p>
          Data is encrypted in transit and at rest, and access controls ensure each person can only
          reach their own data.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
