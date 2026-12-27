import { describe, expect, it } from "vitest";

import { electron_builder_config } from "../src/config/electron_builder.ts";

// ============================================================================
// electron-builder preset
// ============================================================================

describe("electron_builder_config", () => {
  it("packs the built app as an AppImage and a Flatpak named after it, keeping its data where the other builds do", () => {
    const config = electron_builder_config({ id: "x-notes", name: "X-Notes", app_id: "com.xtechlaboratories.xnotes", comment: "Notes", categories: ["Office", "Utility"], link_scheme: "x-notes" }) as {
      appId: string;
      executableName: string;
      files: string[];
      protocols: { schemes: string[] }[];
      linux: { target: string[]; category: string; desktop: { entry: { Categories: string } } };
      appImage: { artifactName: string };
      flatpak: { artifactName: string; finishArgs: string[] };
    };

    expect(config).toMatchObject({ appId: "com.xtechlaboratories.xnotes", productName: "X-Notes", executableName: "x-notes" });
    expect(config.files).toContain("out/renderer/**");
    expect(config.protocols).toEqual([{ name: "X-Notes link", schemes: ["x-notes"] }]);
    expect(config.linux).toMatchObject({ target: ["AppImage", "flatpak"], category: "Office", desktop: { entry: { Categories: "Office;Utility;" } } });
    expect(config.appImage.artifactName).toBe("x-notes-${arch}.AppImage");
    expect(config.flatpak.artifactName).toBe("x-notes-${arch}.flatpak");
    expect(config.flatpak.finishArgs).toContain("--filesystem=xdg-config/x-notes:create");
  });

  it("lets the Flatpak reach what else the app names, beside the base's own", () => {
    const config = electron_builder_config({ id: "x-control", name: "X-Control", app_id: "com.xtechlaboratories.xcontrol", comment: "Devices", flatpak_permissions: ["--system-talk-name=org.bluez", "--socket=pulseaudio"] }) as { flatpak: { finishArgs: string[] } };

    expect(config.flatpak.finishArgs).toEqual(expect.arrayContaining(["--share=network", "--system-talk-name=org.bluez", "--socket=pulseaudio"]));
  });

  it("offers the app's pages on a right click of its icon, each run by its package's own program", () => {
    const options = { id: "x-notes", name: "X-Notes", app_id: "com.xtechlaboratories.xnotes", comment: "Notes", launcher_actions: [{ label: "Pad", opens: "pad" }, { label: "New note", opens: "note/new" }] };
    expect(electron_builder_config({ ...options, link_scheme: "x-notes" })).toMatchObject({
      linux: { desktop: { entry: { Actions: "1-pad;2-note-new;" } } },
      appImage: { desktop: { desktopActions: { "1-pad": { Name: "Pad", Exec: "AppRun --no-sandbox x-notes://pad" } } } },
      flatpak: { desktop: { desktopActions: { "2-note-new": { Name: "New note", Exec: "electron-wrapper x-notes://note/new" } } } },
    });
    expect(JSON.stringify(electron_builder_config(options))).not.toContain("Actions");
    expect(() => electron_builder_config({ ...options, link_scheme: "x-notes", launcher_actions: [{ label: "Odd", opens: "a b; rm" }] })).toThrow("not a route");
  });

  it("gives the Flatpak's entry the class of its window, beside its actions, and leaves the AppImage's alone", () => {
    const options = { id: "x-notes", name: "X-Notes", app_id: "com.xtechlaboratories.xnotes", comment: "Notes" };
    const entry = { StartupWMClass: "com.xtechlaboratories.xnotes" };
    const plain = electron_builder_config(options) as { appImage: object; flatpak: { desktop: object } };
    const with_actions = electron_builder_config({ ...options, link_scheme: "x-notes", launcher_actions: [{ label: "Pad", opens: "pad" }] }) as { flatpak: { desktop: object } };

    expect(plain.flatpak.desktop).toEqual({ entry });
    expect(with_actions.flatpak.desktop).toEqual({ entry, desktopActions: { "1-pad": { Name: "Pad", Exec: "electron-wrapper x-notes://pad" } } });
    expect(plain.appImage).toEqual({ artifactName: "x-notes-${arch}.AppImage" });
    expect(JSON.stringify([with_actions, plain]).match(/StartupWMClass/g)).toHaveLength(2);
  });

  it("leaves out links an app has none of, and files it under Utility unless told", () => {
    const config = electron_builder_config({ id: "x-sample", name: "X-Sample", app_id: "com.xtechlaboratories.xsample", comment: "A sample" });

    expect(config).not.toHaveProperty("protocols");
    expect(config).toMatchObject({ linux: { category: "Utility" } });
  });
});
