// Controlled system-module contract for host tests only.
export const sampleEntry = {
  "version": 1,
  "requestPath": "/cloud/onboarding",
  "reviewPath": "/cloud/organizations/requests",
  "directoryPath": "/cloud/organizations",
  "intro": "Log in or create an account. If you’ve signed in before, use the same method.",
  "linkHelp": "Log in with your original method. In the account menu, open Profile and sign-in methods to connect another method.",
  "providerHints": {
    "microsoft": "Use a work or school account for Microsoft."
  },
  "guides": {
    "first-project": "Start your first project"
  },
  "guideIntro": "Documentation is free. Sign in to read this guide.",
  "libraryIntro": "Documentation is free. Sign in for OSS and hosted guides without joining an organization.",
  "requestLabel": "Request an organization",
  "listLabel": "My organizations",
  "anotherLabel": "Request another organization"
} as const;
