export const CONTACT_EMAIL = "drydock@drydock.org";

export function contactMailto(subject: string, body: string): string {
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export const FEEDBACK_MAILTO = contactMailto(
  "Drydock feedback",
  "Tell us what's broken, confusing, or missing:\n\n",
);
