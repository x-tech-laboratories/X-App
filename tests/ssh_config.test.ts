import { describe, expect, it } from "vitest";

import { host_line_matches, ssh_host_options } from "../src/agent/ssh_config.ts";

const context = { home: "/home/ada", local_user: "ada" };

const config = `
# Every host
ServerAliveInterval 30

Host nas backup-*
    HostName 10.0.0.5
    User root
    Port 2222
    IdentityFile ~/.ssh/nas_ed25519

Host *.lan !printer.lan
    User monitor
    IdentityFile ~/.ssh/%h_key

Host *
    User fallback
    Port 22
    IdentityFile ~/.ssh/id_ed25519
`;

describe("an OpenSSH client config", () => {
  it("gives an alias its real name, user, port and keys, the first value of each keyword winning", () => {
    expect(ssh_host_options(config, "nas", context)).toEqual({
      host_name: "10.0.0.5", user: "root", port: 2222, identity_files: ["/home/ada/.ssh/nas_ed25519", "/home/ada/.ssh/id_ed25519"],
    });
  });

  it("matches wildcards, and lets a ! pattern rule a host out", () => {
    expect(ssh_host_options(config, "odin.lan", context)).toMatchObject({ host_name: null, user: "monitor", port: 22, identity_files: ["/home/ada/.ssh/odin.lan_key", "/home/ada/.ssh/id_ed25519"] });
    expect(ssh_host_options(config, "printer.lan", context)).toMatchObject({ user: "fallback" });
    expect(ssh_host_options(config, "backup-2", context).host_name).toBe("10.0.0.5");
  });

  it("reads keyword=value, quoted values and keywords in any case, and skips Match blocks", () => {
    const text = 'Host "my box"\n  hostname=box.lan\n  USER "ada lovelace"\nMatch exec "true"\n  Port 99\n';
    expect(ssh_host_options(text, "my box", context)).toEqual({ host_name: "box.lan", user: "ada lovelace", port: null, identity_files: [] });
  });

  it("gives nothing for a host no block names", () => {
    expect(ssh_host_options("Host nas\n  User root\n", "odin", context)).toEqual({ host_name: null, user: null, port: null, identity_files: [] });
  });

  it("tells a host line's patterns", () => {
    expect(host_line_matches(["web?"], "web1")).toBe(true);
    expect(host_line_matches(["web?"], "web10")).toBe(false);
    expect(host_line_matches(["!web1"], "web1")).toBe(false);
  });
});
