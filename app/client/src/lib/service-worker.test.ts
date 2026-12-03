import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// main.tsx trata como "velho" todo cache ecos-shell-* com nome diferente do atual: apaga o Service Worker e recarrega.
// Se o nome em main.tsx ficar para trás do public/sw.js, isso acontece em toda sessão nova.
describe("Service Worker", () => {
  it("main.tsx e public/sw.js usam o mesmo nome de cache", () => {
    const raiz = resolve(__dirname, "../..");
    const doMain = /const CACHE_SW_ATUAL = "([^"]+)"/.exec(readFileSync(resolve(raiz, "src/main.tsx"), "utf8"))?.[1];
    const doSw = /const CACHE_SHELL = "([^"]+)"/.exec(readFileSync(resolve(raiz, "public/sw.js"), "utf8"))?.[1];
    expect(doSw).toBeTruthy();
    expect(doMain).toBe(doSw);
  });
});
