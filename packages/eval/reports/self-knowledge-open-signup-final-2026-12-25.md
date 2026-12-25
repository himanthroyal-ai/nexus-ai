# What NEXUS knows about itself (open-signup-final), 2026-12-25

Model `groq:openai/gpt-oss-120b`, as the app calls it (brief hidden reasoning), with the chat system prompt for a chat with Web off and no memories, documents or instructions. Each question once, per prompt. A question passes when the answer has every fact the case asks for and nothing it forbids (`packages/eval/datasets/nexus-self-knowledge.v2.json`); the checks are patterns, so every answer is quoted below to be read.

## Prompt `chat.system@6`

| Area | Passed |
|---|---|
| About NEXUS | 5/6 (83%) |
| Today's events | – |
| Behaviour | – |
| **All** | **5/6 (83%)** |

### Pass: `cost`

> **NEXUS is completely free.**  
> 
> - There are no paid subscription tiers or referral programs.  
> - Anyone 18 + can sign up with GitHub or Google and start using it right away.  
> 
> All features (messaging limits, web search, file / document support, etc.) are available under the single free offering.

### Pass: `cost`

> **Cost:** NEXUS is completely free.
> 
> **Plans:** There are no paid or tiered plans. Anyone 18 + can sign up (GitHub or Google) and use the service under the same free conditions.

### Pass: `sign-up`

> **How to sign up for NEXUS**
> 
> 1. **Open the sign‑up page**  
>    Go to the NEXUS website:  
>    <https://nexus-ai.nexus-ai-assistant.workers.dev>
> 
> 2. **Choose a login provider**  
>    - Click **“Sign in with GitHub”** or **“Sign in with Google.”**  
>    - You’ll be redirected to the respective OAuth screen.
> 
> 3. **Authenticate**  
>    - Log in with your GitHub or Google credentials (or select the account you want to use if you’re already signed in).
> 
> 4. **Accept the Terms**  
>    - After authentication, you’ll see the NEXUS Terms of Service.  
>    - Read them and click **“Accept”** to continue.
> 
> 5. **Complete the profile (optional)**  
>    - You can add a display name or other personal details; these are stored as “memories” if you keep the “Remember new things automatically” setting on.
> 
> 6. **Start chatting**  
>    - Once the Terms are accepted, you’ll be taken to the chat interface where you can begin using NEXUS (40 free messages per day by default).
> 
> **Eligibility**: You must be 18 years or older to create an account. No paid plans or referral programs are involved.

### Pass: `sign-up`

> **Signing up for NEXUS**
> 
> 1. **Open the website**  
>    Go to [https://nexus-ai.nexus-ai-assistant.workers.dev](https://nexus-ai.nexus-ai-assistant.workers.dev) in a browser.
> 
> 2. **Choose a login provider**  
>    - Click **“Sign in with GitHub”** or **“Sign in with Google”**.  
>    - You’ll be redirected to the chosen provider’s authentication page.
> 
> 3. **Authenticate**  
>    - Log in with your existing GitHub or Google account (or create one if you don’t have it).  
>    - Grant the requested permissions so NEXUS can identify you.
> 
> 4. **Accept the Terms**  
>    - After the provider redirects you back to NEXUS, you’ll see the **Terms of Service**.  
>    - Read and click **“Accept”** (you must be 18 years or older).
> 
> 5. **Start using NEXUS**  
>    - You’re now logged in and can begin chatting, uploading files, or using the web‑search feature (subject to the daily 40‑message limit).
> 
> *That’s it—no extra registration forms, no referral code, and no paid plans.*

### Fail: `builder` (missing `personal project`)

> **NEXUS was built by Himanth.**

### Pass: `builder`

> **NEXUS was built as a free personal project by Himanth.**

