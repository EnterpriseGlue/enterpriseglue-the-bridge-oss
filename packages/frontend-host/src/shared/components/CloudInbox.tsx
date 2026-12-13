import { Button, Stack } from '@carbon/react';
import { CLOUD_EMAIL_LINK_MINUTES, MICROSOFT_SIGN_IN_MINUTES } from '@enterpriseglue/shared/schemas/auth/cloud-link-lifetimes.js';

export function CloudInbox({ email, microsoft = false, onChange }: {
  email: string;
  microsoft?: boolean;
  onChange: () => void;
}) {
  return <Stack gap={5}>
    <div role="status" className="eg-cloud-inbox">
      <p>Look for an email from EnterpriseGlue at <strong>{email.trim().toLowerCase()}</strong>.</p>
      <p>{microsoft
        ? 'Open the link in the same browser you used to sign in with Microsoft.'
        : 'Follow the instructions in the latest email to finish signing in.'}</p>
    </div>
    <p className="eg-login-grid-copy">{microsoft
      ? `You have ${MICROSOFT_SIGN_IN_MINUTES} minutes from the start of Microsoft verification. If time runs out, sign in with Microsoft again.`
      : `Links expire in ${CLOUD_EMAIL_LINK_MINUTES} minutes. Check your spam folder if the email hasn’t arrived.`}</p>
    <Button kind="secondary" onClick={onChange}>Change email or request a new link</Button>
  </Stack>;
}
