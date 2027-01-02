// The one place that sends email. Everything else calls sendSignInLink().
//
// With no EMAIL binding (local development, tests, a fresh deploy) the link is
// written to the log. With the binding on, it goes out through Cloudflare
// Email Service. On the Workers Free plan that only delivers to addresses
// verified in the account, so emailed links suit private tools.

export interface SignInLink {
  to: string;
  url: string;
}

export async function sendSignInLink(env: Env, link: SignInLink): Promise<void> {
  const mailer = (env as Env & { EMAIL?: SendEmail }).EMAIL;
  if (!mailer) {
    console.log(`[sign-in link] ${link.to} ${link.url}`);
    return;
  }
  await mailer.send({
    to: link.to,
    from: env.EMAIL_FROM,
    subject: "Your sign-in link",
    text: `Open this link to sign in. It works once and expires in 5 minutes.\n\n${link.url}\n`,
  });
}
