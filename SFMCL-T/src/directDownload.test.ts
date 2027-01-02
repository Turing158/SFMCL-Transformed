import { describe, expect, it } from "vitest";
import { directDownloadFile } from "./directDownload";

describe("direct downloads", () => {
  it("preserves signed links and decodes the file name without query parameters", () => {
    expect(
      directDownloadFile(
        " https://example.com/%E8%B5%84%E6%BA%90.zip?token=a%2Fb ",
      ),
    ).toEqual({
      url: "https://example.com/%E8%B5%84%E6%BA%90.zip?token=a%2Fb",
      path: "资源.zip",
    });
    expect(
      directDownloadFile("http://localhost:8080/", "custom.zip").path,
    ).toBe("custom.zip");
  });

  it("requires a valid HTTP or HTTPS URL", () => {
    for (const url of [
      "",
      "resource.zip",
      "file:///C:/secret",
      "javascript:alert(1)",
      "ftp://example.com/file",
    ]) {
      expect(() => directDownloadFile(url)).toThrow("HTTP 或 HTTPS");
    }
  });

  it("infers safe file names and falls back for empty or oversized names", () => {
    expect(directDownloadFile("https://example.com/a%2Fb.zip").path).toBe(
      "a_b.zip",
    );
    expect(directDownloadFile("https://example.com/CON.zip").path).toBe(
      "_CON.zip",
    );
    expect(directDownloadFile("https://example.com/").path).toBe(
      "download.bin",
    );
    expect(
      directDownloadFile(`https://example.com/${"a".repeat(151)}`).path,
    ).toBe("download.bin");
  });

  it("rejects paths, reserved names and byte-length overflows supplied by the user", () => {
    for (const name of [
      "../file.zip",
      "folder/file.zip",
      "C:\\file.zip",
      "CON.zip",
      "LPT1.txt",
      "file.",
      "x\u0000.zip",
      "资".repeat(51),
    ]) {
      expect(() =>
        directDownloadFile("https://example.com/file", name),
      ).toThrow("文件名称");
    }
    expect(
      directDownloadFile("https://example.com/file", "资".repeat(50)).path,
    ).toHaveLength(50);
  });
});
