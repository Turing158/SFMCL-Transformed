const invalidName = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]/;
const reservedName = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i;

function validName(name: string) {
  return (
    !!name &&
    name !== "." &&
    name !== ".." &&
    !invalidName.test(name) &&
    !/[ .]$/.test(name) &&
    !reservedName.test(name) &&
    new TextEncoder().encode(name).length <= 150
  );
}

export function directDownloadFile(link: string, name = "") {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error("请输入有效的 HTTP 或 HTTPS 文件链接。");
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new Error("请输入有效的 HTTP 或 HTTPS 文件链接。");
  }
  let path = name.trim();
  if (!path) {
    path = url.pathname.split("/").pop() || "download.bin";
    try {
      path = decodeURIComponent(path);
    } catch {
      // A malformed escape should not prevent choosing another file name.
    }
    path = Array.from(path, (char) => (invalidName.test(char) ? "_" : char))
      .join("")
      .replace(/[ .]+$/, "");
    if (reservedName.test(path)) path = `_${path}`;
    if (!validName(path)) path = "download.bin";
  }
  if (!validName(path)) {
    throw new Error("文件名称过长或包含不允许的字符，请使用单个文件名。");
  }
  return { url: url.href, path };
}
