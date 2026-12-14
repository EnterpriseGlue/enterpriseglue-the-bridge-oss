export const testMessages = {
  "version": 1,
  "edition": "Test",
  "requestPath": "/example/join",
  "reviewPath": "/example/review",
  "signIn": "Access test account",
  "read": "Read",
  "readSubject": "Read guide",
  "confirm": "Valid for {minutes} minutes",
  "existing": {
    "subject": "Existing",
    "detail": "Access your account",
    "action": "Log in"
  },
  "review_requested": {
    "subject": "Approval needed · {name}",
    "detail": "Please confirm your decision in the test portal.",
    "action": "Approve",
    "secondary": "Decline"
  },
  "received": {
    "subject": "Received · {name}",
    "detail": "Received",
    "action": "View request"
  },
  "approved": {
    "subject": "Approved · {name}",
    "detail": "Approved",
    "action": "View request"
  },
  "rejected": {
    "subject": "Rejected · {name}",
    "detail": "Declined",
    "action": "View request"
  },
  "ready": {
    "subject": "{name} is ready",
    "detail": "Sign in as {email} to open your organization.",
    "action": "Open {name}"
  },
  "joined": {
    "subject": "Joined {name}",
    "detail": "approved",
    "action": "Open"
  },
  "declined": {
    "subject": "Declined {name}",
    "detail": "declined",
    "action": "List"
  }
} as const;
