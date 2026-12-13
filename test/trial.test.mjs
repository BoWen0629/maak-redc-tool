import test from "node:test";
import assert from "node:assert/strict";
import { buildPlan, renderEnv, renderSite, renderUnit } from "../scripts/trial-instance.mjs";

const base = {
  name: "acme",
  domain: "acme.203.0.113.7.sslip.io",
  port: 8791,
  tls: false,
  runUser: "ubuntu",
  appRoot: "/opt",
  adminUser: "admin",
  node: "/opt/node/bin/node",
};

test("build_plan 生成独立路径与 URL", () => {
  const plan = buildPlan(base);
  assert.equal(plan.service, "helpdesk-acme");
  assert.equal(plan.appDir, "/opt/helpdesk-acme");
  assert.equal(plan.dataDir, "/opt/helpdesk-acme/data");
  assert.equal(plan.url, "http://acme.203.0.113.7.sslip.io");
  assert.equal(plan.unitPath, "/etc/systemd/system/helpdesk-acme.service");
  assert.equal(plan.siteLink, "/etc/nginx/sites-enabled/helpdesk-acme.conf");
});

test("实例名不合法时抛错", () => {
  for (const name of ["", "Acme", "1acme", "acme_x", "a", "x".repeat(30)]) {
    assert.throws(() => buildPlan({ ...base, name }), /实例名不合法/);
  }
});

test("systemd 单元包含运行用户与数据目录", () => {
  const unit = renderUnit(buildPlan(base));
  assert.match(unit, /User=ubuntu/);
  assert.match(unit, /EnvironmentFile=\/opt\/helpdesk-acme\/\.env/);
  assert.match(unit, /ExecStart=\/opt\/node\/bin\/node \/opt\/helpdesk-acme\/src\/server\.js/);
  assert.match(unit, /ReadWritePaths=\/opt\/helpdesk-acme\/data/);
  assert.match(unit, /WantedBy=multi-user\.target/);
});

test("nginx 站点指向本实例端口与域名", () => {
  const site = renderSite(buildPlan(base));
  assert.match(site, /server_name acme\.203\.0\.113\.7\.sslip\.io;/);
  assert.match(site, /proxy_pass http:\/\/127\.0\.0\.1:8791;/);
  assert.match(site, /proxy_buffering off;/);
});

test(".env 包含独立密钥且不启用模拟模式", () => {
  const env = renderEnv(buildPlan(base), {
    credentialsKey: "KEY",
    adminPassword: "PASS",
    signaling: "wss://api.crossdesk.cn:9099",
  });
  assert.match(env, /^NODE_ENV=production$/m);
  assert.match(env, /^PORT=8791$/m);
  assert.match(env, /^CREDENTIALS_KEY=KEY$/m);
  assert.match(env, /^MOCK_REMOTE=0$/m);
  assert.match(env, /^COOKIE_SECURE=0$/m);
});

test("两个实例互不影响（路径/服务名不同）", () => {
  const a = buildPlan(base);
  const b = buildPlan({ ...base, name: "beta", port: 8792 });
  assert.notEqual(a.service, b.service);
  assert.notEqual(a.appDir, b.appDir);
  assert.notEqual(a.sitePath, b.sitePath);
});

test("子路径模式：URL 带前缀，nginx 去掉前缀转发", () => {
  const plan = buildPlan({ ...base, domain: "203.0.113.7", pathPrefix: "/t/acme" });
  assert.equal(plan.url, "http://203.0.113.7/t/acme");
  assert.equal(plan.pathPrefix, "/t/acme");

  const site = renderSite(plan);
  assert.match(site, /location = \/t\/acme \{/);
  assert.match(site, /location \/t\/acme\/ \{/);
  assert.match(site, /proxy_pass http:\/\/127\.0\.0\.1:8791\//);
  assert.match(site, /return 301 \/t\/acme\//);

  const env = renderEnv(plan, { credentialsKey: "KEY", adminPassword: "PASS", signaling: "wss://api.crossdesk.cn:9099" });
  assert.match(env, /^BASE_URL=http:\/\/203\.0\.113\.7\/t\/acme$/m);
  assert.match(env, /^BASE_PATH=\/t\/acme$/m);
});

test("--path 不合法时抛错", () => {
  for (const pathPrefix of ["t/acme", "/t/../x", "/t//x", "/t/ac me"]) {
    assert.throws(() => buildPlan({ ...base, pathPrefix }), /--path/);
  }
});
