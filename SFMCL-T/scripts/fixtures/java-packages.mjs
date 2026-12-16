export function javaPackagesFixture() {
  const test = window.__pixelTest;
  const original = window.__TAURI_INTERNALS__.invoke;
  const base = { major: 21, architecture: "x64", packageType: "jre", size: 49108427 };
  const items = [
    { ...base, id: "zulu:first", distribution: "zulu", version: "21.0.13.1", name: "zulu21.54.201-ca-jre21.0.13.1-win_x64.zip" },
    { ...base, id: "temurin:first", distribution: "temurin", version: "21.0.13.1+2-LTS", name: "OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip" },
    { ...base, id: "temurin:old", distribution: "temurin", version: "21.0.11+10-LTS", name: "OpenJDK21U-jre_x64_windows_hotspot_21.0.11_10.zip" },
  ];
  test.javaPackages = items;
  test.finishJava = (id, status = "completed") => {
    const job = test.tasks.jobs.find((job) => job.id === id);
    if (!job) throw Error("No Java job");
    job.status = status; job.clearable = true;
    if (status === "completed") {
      const path = "C:/Pixel-Test/runtimes/temurin-21/bin/java.exe";
      test.data.settings.javaPaths.push(path);
      if (job.target) {
        test.versionSettings[job.target] ??= { useGlobal: true, settings: structuredClone(test.data.settings) };
        if (!test.versionSettings[job.target].settings.javaPaths.includes(path)) test.versionSettings[job.target].settings.javaPaths.push(path);
      }
    }
  };
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const operation = args?.operation;
    if (command !== "request" || !operation?.startsWith("java.packages.")) return original(command, args);
    const payload = args.payload || {};
    test.requests.push({ operation, payload: structuredClone(payload) });
    const failure = test.failures[operation];
    const delay = test.delays[operation];
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (failure) throw Error(failure);
    if (operation === "java.packages.info") return { majors: [8, 11, 16, 17, 21, 25], platform: "windows", architecture: "x64" };
    if (operation === "java.packages.search") {
      const matches = test.javaPackages.filter((p) => (!payload.major || p.major === payload.major) && (payload.architecture === "all" || p.architecture === payload.architecture) && (payload.packageType === "all" || p.packageType === payload.packageType) && (payload.distribution === "all" || p.distribution === payload.distribution) && (!payload.version || p.version.startsWith(payload.version)));
      return { items: matches, hasMore: payload.page === 0 && matches.length > 0, warnings: test.javaWarnings || [] };
    }
    if (operation === "java.packages.install") {
      const id = `java-${test.tasks.jobs.length}`;
      test.tasks.jobs.push({ id, title: "安装 Java 21", status: "running", steps: [{ name: "下载与校验", status: "running", detail: "正在下载" }], currentStep: 0, downloadId: null, log: [], createdAt: Date.now(), target: payload.versionId });
      return id;
    }
    throw Error(`Unexpected Java operation: ${operation}`);
  };
}
