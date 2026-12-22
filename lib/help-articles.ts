/**
 * Help Center article copy for the Account Management and Security & Privacy
 * support pages.
 *
 * Articles only describe what the app does today. Links point at real routes;
 * settings links use the `?section=` query param that
 * `app/settings/preferences` reads to open a section.
 */

export interface HelpArticleLink {
  label: string;
  href: string;
}

export interface HelpArticleSection {
  heading: string;
  /** Optional paragraph shown under the heading. */
  body?: string;
  /** Rendered as a numbered list. */
  steps?: string[];
  /** Rendered as a bulleted list. */
  bullets?: string[];
}

export interface HelpArticle {
  /** Matches the TabsContent value on the page. */
  id: string;
  title: string;
  intro: string;
  sections: HelpArticleSection[];
  links: HelpArticleLink[];
  /** Search terms added to the parent topic in `lib/help-center-data.ts`. */
  keywords: string[];
}

export const SETTINGS_ROUTE = "/settings/preferences";

export const settingsSection = (section: string) =>
  `${SETTINGS_ROUTE}?section=${section}`;

export const SUPPORT_EMAIL = "support@stellopay.com";

export const ACCOUNT_MANAGEMENT_ARTICLES = {
  profileSettings: {
    id: "profile-settings",
    title: "Updating Your Profile Settings",
    intro:
      "Your profile holds the details shown on your account and used on payments, invoices and statements. You can change them at any time from Settings.",
    sections: [
      {
        heading: "Editing your profile",
        steps: [
          "Open Settings and select the Account section.",
          "Update any of First Name, Last Name, Display Name, Email, Timezone, Currency, Legal Entity or Billing Country.",
          "To change your picture, use Profile photo and choose an image.",
          "Select Save Changes. If you leave the page with unsaved edits, Stellopay asks you to confirm first.",
        ],
      },
      {
        heading: "Good to know",
        bullets: [
          "Your email must be a valid address before changes can be saved.",
          "Timezone controls how dates and times appear across the dashboard and reports.",
          "Currency sets the settlement currency used for your balances and reports.",
          "Cookie Preferences in the same section lets you turn analytics and marketing cookies on or off. Essential cookies always stay on.",
        ],
      },
    ],
    links: [
      { label: "Open Account settings", href: settingsSection("account") },
    ],
    keywords: [
      "profile photo",
      "display name",
      "timezone",
      "currency",
      "cookies",
    ],
  },
  accountVerification: {
    id: "account-verification",
    title: "Verifying Your Account",
    intro:
      "New Stellopay accounts confirm their email address before signing in, so we know messages about payments and security reach you.",
    sections: [
      {
        heading: "Verifying your email address",
        steps: [
          "After you sign up, open the verification email Stellopay sends you.",
          "Select the link in the email. It opens the Verify Email page and confirms your address.",
          "Once you see the confirmation, sign in with your email and password.",
        ],
      },
      {
        heading: "If the link does not work",
        bullets: [
          "Verification links expire. If yours has expired or was already used, request a new one from the Verify Email page.",
          "Check your spam or junk folder, and make sure you signed up with the address you are checking.",
        ],
      },
    ],
    links: [
      { label: "Go to Verify Email", href: "/verify-email" },
      { label: "Sign in", href: "/auth/login" },
    ],
    keywords: ["verify email", "verification link", "confirm email", "resend"],
  },
  linkedAccounts: {
    id: "linked-accounts",
    title: "Managing Linked Wallets",
    intro:
      "Stellopay sends and receives payments through a Stellar wallet. Today the app connects to the Freighter browser extension.",
    sections: [
      {
        heading: "Connecting Freighter",
        steps: [
          "Install the Freighter extension in your browser and create or import a Stellar account in it.",
          "In Stellopay, select Connect Wallet on the dashboard or in the top navigation.",
          "Approve the connection request in the Freighter pop-up. Your wallet address then appears in Stellopay.",
        ],
      },
      {
        heading: "Managing connected wallets",
        bullets: [
          "Open Settings and select the Wallets section to see your connected wallets.",
          "Give a wallet a nickname with the edit button, so it is easy to recognise.",
          "Remove a wallet you no longer use. Removing it from Stellopay does not touch the funds in the wallet itself.",
          "To switch accounts, change the active account in Freighter. Use Disconnect wallet in the navigation to end the connection.",
        ],
      },
      {
        heading: "If Freighter will not connect",
        bullets: [
          "Make sure the extension is installed and unlocked, then try again.",
          "If you declined the request in Freighter, select Connect Wallet again and approve it.",
          "Check that Freighter and Stellopay are on the same Stellar network.",
        ],
      },
    ],
    links: [
      { label: "Open Wallet settings", href: settingsSection("wallets") },
    ],
    keywords: ["freighter", "wallet", "connect wallet", "stellar", "nickname"],
  },
  loginIssues: {
    id: "login-issues",
    title: "Fixing Sign-In Problems",
    intro:
      "Most sign-in problems come down to a password, an unverified email or an expired session. Work through the checks below.",
    sections: [
      {
        heading: "Forgotten password",
        steps: [
          "On the sign-in page, select the forgot password link.",
          "Enter the email address on your account and request a reset link.",
          "Open the email and follow the link to choose a new password.",
        ],
      },
      {
        heading: "Other common causes",
        bullets: [
          "Email not verified: confirm your address first (see Verifying Your Account).",
          "Session expired: for your security, Stellopay signs you out after a period of inactivity. Sign in again to continue.",
          "Authenticator code rejected: check that the time on your phone is set automatically. If you lost your phone, use one of your backup codes.",
          "Signed out unexpectedly: someone may have used Sign out every other session. If that was not you, change your password.",
        ],
      },
    ],
    links: [
      { label: "Sign in", href: "/auth/login" },
      { label: "Reset your password", href: "/auth/forgot-password" },
    ],
    keywords: [
      "sign in",
      "forgot password",
      "session expired",
      "locked out",
      "backup code",
    ],
  },
  accountDeactivation: {
    id: "account-deactivation",
    title: "Deactivating Your Account",
    intro:
      "You cannot deactivate or delete a Stellopay account yourself in the app yet. Our support team handles these requests.",
    sections: [
      {
        heading: "Before you ask for deactivation",
        bullets: [
          "Download any statements and tax documents you need from the Statements section in Settings.",
          "Export your audit log from the Audit Log section if you need a record of account activity.",
          "Remove wallets you no longer want linked from the Wallets section. Your funds stay in your wallet.",
        ],
      },
      {
        heading: "Requesting deactivation",
        steps: [
          `Email ${SUPPORT_EMAIL} from the address on your account.`,
          "Tell us you want your account deactivated, and why if you are happy to share.",
          "Support will confirm your identity before acting on the request.",
        ],
      },
    ],
    links: [
      { label: "Open Statements", href: settingsSection("documents") },
      { label: "Open Audit Log", href: settingsSection("audit") },
    ],
    keywords: ["deactivate", "close account", "delete account"],
  },
} satisfies Record<string, HelpArticle>;

export const SECURITY_PRIVACY_ARTICLES = {
  secureAccount: {
    id: "secure-account",
    title: "Keeping Your Account Secure",
    intro:
      "All of Stellopay's account protection lives in the Security section of Settings. A few minutes there makes your account much harder to break into.",
    sections: [
      {
        heading: "Recommended setup",
        steps: [
          "Open Settings and select the Security section.",
          "Under Password and recovery, set a password with at least 8 characters, one uppercase letter and one special character.",
          "Turn on Authenticator app verification. Scan the QR code (or copy the secret key) into your authenticator app, then enter the 6-digit code to finish.",
          "Save your backup codes somewhere safe. Each code works once if you lose your phone, and you can regenerate the set at any time.",
          "Turn on New device approval and Large transfer approval for extra checks on unusual activity.",
        ],
      },
      {
        heading: "Review your sessions",
        bullets: [
          "Active sessions lists every device signed in to your account.",
          "Use Sign out every other session if you see a device you do not recognise, then change your password.",
          "Turn on Security notifications in the Notifications section to hear about sign-ins and password changes.",
        ],
      },
    ],
    links: [
      { label: "Open Security settings", href: settingsSection("security") },
      {
        label: "Open Notification settings",
        href: settingsSection("notifications"),
      },
    ],
    keywords: ["authenticator", "backup codes", "active sessions", "password"],
  },
  reportSuspicious: {
    id: "report-suspicious",
    title: "Reporting Suspicious Activity",
    intro:
      "If you notice a payment, sign-in or settings change you did not make, act quickly to secure your account, then tell us.",
    sections: [
      {
        heading: "Secure your account first",
        steps: [
          "Open the Security section in Settings and use Sign out every other session.",
          "Change your password under Password and recovery.",
          "Turn on Authenticator app verification if it is not already on.",
          "If your wallet itself may be compromised, move your funds to a new wallet in Freighter and remove the old one from the Wallets section.",
        ],
      },
      {
        heading: "Then report it",
        bullets: [
          "Check the Audit Log section for the activity in question, and export it as CSV.",
          "Note the transaction IDs from the Transactions page for any payments you did not make.",
          `Email ${SUPPORT_EMAIL} with what happened, when, and the details above.`,
          "Blockchain payments cannot be reversed by Stellopay, so report quickly. We will help you work out what happened.",
        ],
      },
    ],
    links: [
      { label: "Open Security settings", href: settingsSection("security") },
      { label: "Open Audit Log", href: settingsSection("audit") },
      { label: "View transactions", href: "/transactions" },
    ],
    keywords: ["suspicious", "unauthorized", "phishing", "report", "audit log"],
  },
  dataProtection: {
    id: "data-protection",
    title: "How Your Data Is Protected",
    intro:
      "Stellopay keeps the data it stores to what it needs to run your account, and leaves control of your funds with you.",
    sections: [
      {
        heading: "What stays with you",
        bullets: [
          "Your wallet's private keys stay in Freighter. Stellopay never sees or stores them, and nobody from Stellopay will ever ask for them.",
          "Every payment must be approved in your wallet, so Stellopay cannot move funds without your signature.",
        ],
      },
      {
        heading: "Controls you have",
        bullets: [
          "Cookie Preferences in the Account section let you turn analytics and marketing cookies off. Only essential cookies are always on.",
          "The Audit Log section records account activity, and you can export it as CSV at any time.",
          "Statements and tax documents can be downloaded from the Statements section.",
          "The Notifications section lets you choose which emails and alerts you receive.",
        ],
      },
    ],
    links: [
      { label: "Open Account settings", href: settingsSection("account") },
      { label: "Open Audit Log", href: settingsSection("audit") },
    ],
    keywords: ["data protection", "private keys", "cookies", "export"],
  },
} satisfies Record<string, HelpArticle>;
