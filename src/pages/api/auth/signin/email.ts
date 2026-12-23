import { emailRoute } from '~/server/emailRoute';

export const config = { api: { bodyParser: false } };

export default emailRoute(false);
