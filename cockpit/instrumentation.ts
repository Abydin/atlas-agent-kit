export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { captureApproverToken } = await import("./lib/childEnv");
    captureApproverToken();
  }
}
