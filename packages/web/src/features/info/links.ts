/**
 * Where Feedback and Privacy send people (design/m8-p9-small-items.md section 5). An operator can point users at
 * their own help desk with VITE_FEEDBACK_URL and VITE_DOCS_URL at build time.
 */
const env = import.meta.env as Record<string, string | undefined>;

export const PROJECT_URL = 'https://github.com/visionintegrations/evenbooks';
export const FEEDBACK_URL = env.VITE_FEEDBACK_URL || `${PROJECT_URL}/issues`;
export const DOCS_URL = env.VITE_DOCS_URL || `${PROJECT_URL}/tree/main/docs/evenbooks`;
