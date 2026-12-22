/** One address for every contact link, so it can change without a copy hunt. */
export const supportEmail: string = import.meta.env.VITE_SUPPORT_EMAIL || 'hello@vazhi.app'
export const supportMailto = (subject: string) => `mailto:${supportEmail}?subject=${encodeURIComponent(subject)}`
