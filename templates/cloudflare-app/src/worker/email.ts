// The one place that sends email. Everything else calls sendSignInLink().
//
// With the EMAIL binding on, the link goes out through Cloudflare Email
// Service. On the Workers Free plan that only delivers to addresses verified
// in the account, so emailed links suit private tools.
//
// With no binding, the link is written to the log only when
// LOG_SIGN_IN_LINKS is "true". That is a local development setting
// (.dev.vars). Anyone who can read the log can sign in as that user, so a
// deployed Worker never logs a link or an address: it logs that nothing was
// sent and the user gets no link.

export interface SignInLink {
  to: string;
  url: string;
}

export async function sendSignInLink(env: Env, link: SignInLink): Promise<void> {
  const mailer = (env as Env & { EMAIL?: SendEmail }).EMAIL;
  if (mailer) {
    await mailer.send({
      to: link.to,
      from: env.EMAIL_FROM,
      subject: "Your sign-in link",
      text: `Open this link to sign in. It works once and expires in 5 minutes.\n\n${link.url}\n`,
    });
    return;
  }
  if (env.LOG_SIGN_IN_LINKS === "true") {
    console.log(`[sign-in link] ${link.to} ${link.url}`);
    return;
  }
  console.error("[sign-in link] not sent: no EMAIL binding, and LOG_SIGN_IN_LINKS is off");
}
