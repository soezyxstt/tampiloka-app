export default ({ mode }: { mode?: string }) => {
  if (mode !== "staging" && mode !== "production") {
    throw new Error("Select --mode staging or --mode production for Portal deployment.");
  }
  const staging = mode === "staging";

  return {
    worker: {
      name: staging ? "tampiloka-app-staging" : "tampiloka-app",
      compatibilityDate: "2026-12-02",
      domains: [staging ? "app-staging.tampiloka.site" : "app.tampiloka.site"],
      workersDev: false,
      assets: { notFoundHandling: "single-page-application" },
    },
  };
};
