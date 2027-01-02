import { magicLinkClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Same origin as the Worker, so no base URL is needed.
export const authClient = createAuthClient({
  plugins: [magicLinkClient()],
});
