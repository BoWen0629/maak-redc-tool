import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBasePath } from "../src/config.js";
import { rewriteHtml } from "../src/static.js";

test("normalizeBasePath：根路径归空，合法前缀保留", () => {
  assert.equal(normalizeBasePath(""), "");
  assert.equal(normalizeBasePath("/"), "");
  assert.equal(normalizeBasePath("/t/acme"), "/t/acme");
  assert.equal(normalizeBasePath("/t/acme/"), "/t/acme");
});

test("normalizeBasePath：非法前缀抛错", () => {
  for (const value of ["t/acme", "/t/../x", "/t//x", "/t/ac me", "/t?x"]) {
    assert.throws(() => normalizeBasePath(value), /BASE_PATH/);
  }
});

test("rewriteHtml：绝对链接补前缀并注入全局变量", () => {
  const html = '<html><head><title>x</title></head><body><a href="/help/">求助</a><script src="/assets/a.js"></script><img src="//cdn.example.com/a.png"></body></html>';
  const out = rewriteHtml(html, "/t/acme");
  assert.match(out, /window\.__HELPDESK_BASE__="\/t\/acme"/);
  assert.match(out, /href="\/t\/acme\/help\/"/);
  assert.match(out, /src="\/t\/acme\/assets\/a\.js"/);
  assert.match(out, /src="\/\/cdn\.example\.com\/a\.png"/);
});

test("rewriteHtml：根路径部署保持原样", () => {
  const html = '<html><head></head><body><a href="/help/">求助</a></body></html>';
  assert.equal(rewriteHtml(html, ""), html);
});
