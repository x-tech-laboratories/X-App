# What every X-app's flake builds the same way: the server package, the desktop package, the NixOS module and the dev
# shells. An app describes itself once and passes that, with its package set, to each function:
#
#   app = {
#     name = "x-budget"; display_name = "X-Budget"; env_prefix = "X_BUDGET"; src = ../.;
#     description = "Budgets, monthly transactions and reports, synced through your own server";
#     module_description = "a web app for budgets and monthly transactions that its devices sync with";
#     desktop_comment = "Budgets, monthly transactions and reports";
#     port = 7740; sync_port = 27741; database_file = "budget.db"; sync_example = "https://budget.example.org/api/";
#   };
#
# An app may also give git_dependencies, each lock entry fetched over https, such as
# { "node_modules/@x-tech-laboratories/smartharness" = "https://github.com/x-tech-laboratories/SmartHarness.git"; },
# since the lock names them by ssh, which needs a key; and link_scheme, such as "codex", whose links the desktop opens.
# launcher_actions, such as [ { id = "1-inbox"; label = "Inbox"; opens = "inbox"; } ], are the pages a right click on the
# app's icon offers, for an app with links.
# desktop_path, such as [ "libnotify" ] or pkgs: [ pkgs.libnotify ], puts programs the desktop app runs on its PATH, and state_name, such
# as "x-tasks-server", keeps an older service's data folder /var/lib/<state_name> in place of /var/lib/<name>.
# revision, such as self.rev or self.dirtyRev or null, is the commit the app's About section shows.
# sources, such as [ "src/core" "src/monitors" ], are more folders the server runs from beside src/server and
# src/shared, and programs, such as { x-monitor-agent = "src/agent/main.ts"; }, are more commands the package runs.
# An app that is one manifest says all this in it instead: app_of ../. reads the app.json X-App's build wrote from it, and
# app_flake gives the flake's outputs whole.
# native_modules, such as [ "usocket" ], are npm packages with native code: built for Node in the server and WPE-Node
# packages and for Electron's own Node in the desktop package.
# x_de = true also gives the flake the package X-DE loads, x-de, for an app without native_modules.
let
  # The node-gyp rebuilds that build each of the app's native modules for Electron's headers.
  electron_rebuilds =
    pkgs: app: electron:
    pkgs.lib.concatMapStrings (module: ''
      npm_config_nodedir=${electron.headers} node ${pkgs.node-gyp}/lib/node_modules/node-gyp/bin/node-gyp.js rebuild --directory=node_modules/${module} --nodedir=${electron.headers}
    '') (app.native_modules or [ ]);

  # The app's npm packages, read from package-lock.json so there is no deps hash to keep in step with it.
  npm_deps =
    pkgs: app:
    pkgs.importNpmLock {
      npmRoot = app.src;
      fetcherOpts = builtins.mapAttrs (_: url: { inherit url; }) (app.git_dependencies or { });
    };

  # The programs the desktop app runs, named as nixpkgs has them or given by a function of it.
  desktop_programs =
    pkgs: app:
    let
      programs = app.desktop_path or [ ];
    in
    if builtins.isFunction programs then
      programs pkgs
    else
      map (name: pkgs.lib.getAttrFromPath (pkgs.lib.splitString "." name) pkgs) programs;

  # The build's environment, with the About section's commit from the app's revision, as a store copy has no .git.
  build_env =
    app:
    {
      ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
    }
    // (if (app.revision or null) != null then { X_APP_COMMIT = app.revision; } else { });

  # Copies in each package node_modules only links to.
  copy_linked_packages = ''
    for link in node_modules/* node_modules/@*/*; do
      if [ -L "$link" ]; then
        target=$(readlink -f "$link")
        rm "$link"
        cp -r --no-preserve=mode "$target" "$link"
      fi
    done
  '';

  # Leaves out what only development needs. importNpmLock puts the original lock back, whose git entries npm would
  # fetch again, so prune runs on its copy; a git or folder dependency is linked from its store path, where Node would
  # look for its own dependencies, so it is copied in.
  prune_steps = ''
    mv package.json package.json.orig
    mv package-lock.json package-lock.json.orig
    cp --no-preserve=mode $npmDeps/package.json $npmDeps/package-lock.json .
    npm prune --omit=dev --no-save --ignore-scripts
    mv package.json.orig package.json
    mv package-lock.json.orig package-lock.json
    ${copy_linked_packages}'';

  # Leaves out of a built app what it never loads: the build tools, source maps, type declarations and every optional package, node-datachannel's native addon for WebRTC and all other native files npm picks by processor among them.
  trim_steps = ''
    cp package.json package.json.orig
    cp --no-preserve=mode $npmDeps/package.json $npmDeps/package-lock.json .
    npm prune --omit=dev --omit=optional --no-save --ignore-scripts --offline
    mv package.json.orig package.json
    rm -f package-lock.json node_modules/.package-lock.json
    ${copy_linked_packages}
    find node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete
  '';

  # The package set for the Android SDK, which is unfree and needs its license accepted.
  android_packages =
    nixpkgs: system:
    import nixpkgs {
      inherit system;
      config = {
        allowUnfree = true;
        android_sdk.accept_license = true;
      };
    };

  # The default build-tools and SDKs of Capacitor 9 (Android Gradle plugin 9, SDK 37.0) and of Capacitor 8 (SDK 36).
  build_tools = "36.0.0";
  # The NDK and CMake X-App's Node glue is built with, for an app whose daemon runs on the phone (xAppPhoneDaemon).
  ndk_version = "28.2.13676358";
  android_sdk_options = {
    platformVersions = [
      "36"
      "37.0"
    ];
    buildToolsVersions = [
      "35.0.0"
      build_tools
    ];
    includeNDK = true;
    ndkVersions = [ ndk_version ];
    cmakeVersions = [ "3.22.1" ];
  };

  # A shell with Node, a JDK and an Android SDK with these options, and the tools given.
  android_shell_with =
    nixpkgs: system: extra_options: tools:
    let
      android_pkgs = android_packages nixpkgs system;
      android_sdk =
        (android_pkgs.androidenv.composeAndroidPackages (android_sdk_options // extra_options)).androidsdk;
    in
    android_pkgs.mkShell {
      packages = [
        android_pkgs.nodejs_24
        android_pkgs.jdk21
        android_sdk
      ]
      ++ tools;
      shellHook = ''
        export ELECTRON_SKIP_BINARY_DOWNLOAD=1
        export ANDROID_HOME="${android_sdk}/libexec/android-sdk"
        export ANDROID_SDK_ROOT="$ANDROID_HOME"
        export JAVA_HOME="${android_pkgs.jdk21.home}"
        # Gradle fetches its own aapt2, which cannot run on NixOS, so it is pointed at the SDK's.
        export GRADLE_OPTS="-Dorg.gradle.project.android.aapt2FromMavenOverride=$ANDROID_HOME/build-tools/${build_tools}/aapt2 -Dorg.gradle.project.xAppNdkVersion=${ndk_version}"
      '';
    };

  # An app that is one manifest, whose build writes the server into out/server with its entries.
  is_manifest = app: app.is_manifest or false;
in
rec {
  # ── An app that is one manifest ────────────────────────────────────────────

  # What the other functions take of the app in the folder, from its app.json.
  app_of =
    src: builtins.fromJSON (builtins.readFile (src + "/app.json")) // { inherit src; is_manifest = true; };

  # A flake's outputs for the app in the folder, from its inputs: self, nixpkgs and, for the system's WebKit, wpe-node.
  app_flake =
    inputs@{ self, nixpkgs, ... }:
    src:
    let
      app = app_of src // {
        revision = self.rev or self.dirtyRev or null;
      };
      each_system = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
    in
    {
      packages = each_system (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = package pkgs app;
        }
        // nixpkgs.lib.optionalAttrs (app.desktop or true) {
          desktop = desktop_package pkgs app;
        }
        // nixpkgs.lib.optionalAttrs ((app.desktop or true) && pkgs.stdenv.hostPlatform.isLinux && inputs ? wpe-node) {
          wpe-node = wpe_node_package inputs.wpe-node pkgs app;
        }
        // nixpkgs.lib.optionalAttrs ((app.x_de or false) && pkgs.stdenv.hostPlatform.isLinux && inputs ? wpe-node) {
          x-de = x_de_package inputs.wpe-node pkgs app;
        }
      );
      devShells = each_system (system: {
        default = shell nixpkgs.legacyPackages.${system} app;
        android = android_shell nixpkgs system;
        android-emulator = android_emulator_shell nixpkgs system app;
      });
      nixosModules.default = module self app;
    };

  # ── Server ─────────────────────────────────────────────────────────────────

  # The web server, from out/server or its .ts files, in lib/<name> since Node runs no .ts from under node_modules.
  package =
    pkgs: app:
    let
      inherit (pkgs) lib;
      nodejs = pkgs.nodejs_24;
      has = path: builtins.pathExists (app.src + "/${path}");
      server_file = if is_manifest app then "out/server/server.js" else "src/server/main.ts";
      password_file =
        if is_manifest app then "out/server/hash_password.js" else "src/server/hash_password.ts";
      shared_sources = builtins.filter has (
        [
          "src/app.ts"
          "src/server"
          "src/shared"
        ]
        ++ (app.sources or [ ])
      );
    in
    pkgs.buildNpmPackage {
      pname = app.name;
      version = (lib.importJSON (app.src + "/package.json")).version;
      src = lib.cleanSource app.src;

      inherit nodejs;
      # Read from package-lock.json, so there is no deps hash to keep in step with it.
      npmDeps = npm_deps pkgs app;
      npmConfigHook = pkgs.importNpmLock.npmConfigHook;
      # npm unpacks a git dependency through its cache, so the cache must be writable.
      makeCacheWritable = (app.git_dependencies or { }) != { };
      env = build_env app;

      # npm's own node-gyp builds the native modules, which needs Python.
      nativeBuildInputs = [
        pkgs.makeWrapper
      ]
      ++ lib.optional ((app.native_modules or [ ]) != [ ]) pkgs.python3;

      installPhase = ''
        runHook preInstall

        ${prune_steps}

        mkdir -p $out/lib/${app.name}/src $out/lib/${app.name}/out
        cp -r package.json node_modules $out/lib/${app.name}/
        cp -r out/web $out/lib/${app.name}/out/
        ${
          if is_manifest app then
            "cp -r out/server $out/lib/${app.name}/out/"
          else
            "cp -r ${lib.concatStringsSep " " shared_sources} $out/lib/${app.name}/src/"
        }

        makeWrapper ${lib.getExe nodejs} $out/bin/${app.name} \
          --add-flags "--disable-warning=ExperimentalWarning $out/lib/${app.name}/${server_file}" \
          --set-default NODE_ENV production
      ''
      + lib.optionalString (is_manifest app || has password_file) ''

        makeWrapper ${lib.getExe nodejs} $out/bin/${app.name}-hash-password \
          --add-flags "--disable-warning=ExperimentalWarning $out/lib/${app.name}/${password_file}"
      ''
      + lib.concatStrings (
        lib.mapAttrsToList (command: script: ''

          makeWrapper ${lib.getExe nodejs} $out/bin/${command} \
            --add-flags "--disable-warning=ExperimentalWarning $out/lib/${app.name}/${script}" \
            --set-default NODE_ENV production
        '') (app.programs or { })
      )
      + ''

        runHook postInstall
      '';

      meta = {
        inherit (app) description;
        license = lib.licenses.gpl3Plus;
        mainProgram = app.name;
      };
    };

  # ── Desktop ────────────────────────────────────────────────────────────────

  # The Electron app with its own daemon, run on nixpkgs' Electron, since the npm one cannot run on NixOS.
  desktop_package =
    pkgs: app:
    let
      inherit (pkgs) lib;
      electron = app.electron or pkgs.electron_45;
      # WPE-Node runs the app on Node itself, for which npm already built the native modules.
      for_electron = (app.desktop_runtime or "electron") == "electron";
    in
    pkgs.buildNpmPackage {
      pname = "${app.name}-desktop";
      version = (lib.importJSON (app.src + "/package.json")).version;
      src = lib.cleanSource app.src;

      nodejs = pkgs.nodejs_24;
      npmDeps = npm_deps pkgs app;
      npmConfigHook = pkgs.importNpmLock.npmConfigHook;
      # npm unpacks a git dependency through its cache, so the cache must be writable.
      makeCacheWritable = (app.git_dependencies or { }) != { };
      env = build_env app;

      nativeBuildInputs = [
        pkgs.makeWrapper
        pkgs.copyDesktopItems
      ]
      ++ lib.optionals ((app.native_modules or [ ]) != [ ]) [
        pkgs.python3
        pkgs.node-gyp
      ];

      # The daemon runs on Electron's own Node, so each native module is built again for it.
      preBuild = lib.optionalString for_electron (electron_rebuilds pkgs app electron);

      npmBuildScript = "build:desktop";

      installPhase = ''
        runHook preInstall

        ${prune_steps}
        mkdir -p $out/lib/${app.name}-desktop
        cp -r out resources package.json node_modules $out/lib/${app.name}-desktop/
        install -Dm644 resources/icon.svg $out/share/icons/hicolor/scalable/apps/${app.name}.svg
        makeWrapper ${lib.getExe electron} $out/bin/${app.name}-desktop \
          --add-flags $out/lib/${app.name}-desktop \
          --unset ELECTRON_RUN_AS_NODE \
          --set ${app.env_prefix}_LAUNCHER ${app.name}-desktop${
            lib.optionalString (
              app ? desktop_path
            ) " --prefix PATH : ${lib.makeBinPath (desktop_programs pkgs app)}"
          }

        runHook postInstall
      '';

      desktopItems = [
        (pkgs.makeDesktopItem {
          name = app.name;
          desktopName = app.display_name;
          comment = app.desktop_comment;
          # A link in the app's scheme, such as from a notification, opens the app on its page.
          exec = "${app.name}-desktop" + lib.optionalString (app ? link_scheme) " %U";
          icon = app.name;
          categories = app.desktop_categories or [ "Utility" ];
          mimeTypes = lib.optional (app ? link_scheme) "x-scheme-handler/${app.link_scheme}";
          # The pages a right click on the app's icon offers.
          actions = lib.optionalAttrs (app ? link_scheme) (
            lib.listToAttrs (
              map (action: {
                name = action.id;
                value = {
                  name = action.label;
                  exec = "${app.name}-desktop ${app.link_scheme}://${action.opens}";
                };
              }) (app.launcher_actions or [ ])
            )
          );
        })
      ];

      meta = {
        description = "${app.display_name} as a desktop app with its own database";
        license = lib.licenses.gpl3Plus;
        mainProgram = "${app.name}-desktop";
      };
    };

  # The desktop app run by WPE-Node on the system WebKit, which draws through the GPU where Chromium cannot, such as on
  # the PinePhone, and needs far less memory than Electron. wpe-node is WPE-Node's flake
  # (github:WPE-Node/wpe-node), an input of the app's own; the program keeps the desktop name, so the desktop entry and
  # the login entry start it. Its native modules are built for Node, which WPE-Node runs the app on.
  wpe_node_package =
    wpe-node: pkgs: app:
    let
      desktop = (import ./lib.nix).desktop_package pkgs (app // { desktop_runtime = "node"; });
    in
    wpe-node.lib.${pkgs.stdenv.hostPlatform.system}.wrap_app {
      name = "${app.name}-desktop";
      app = "${desktop}/lib/${app.name}-desktop";
      share = desktop;
      environment."${app.env_prefix}_LAUNCHER" = "${app.name}-desktop";
      path = desktop_programs pkgs app;
    };

  # The earlier name, from when WPE-Node was X-WebView.
  webview_package = (import ./lib.nix).wpe_node_package;

  # The app as X-DE loads it, made from the WPE-Node package without anything of the build machine, so that one package runs on every processor.
  x_de_package =
    wpe-node: pkgs: app:
    let
      inherit (pkgs) lib;
      name = "${app.name}-desktop";
      built = wpe_node_package wpe-node pkgs app;
      version = (lib.importJSON (app.src + "/package.json")).version;
      x_de =
        pkgs.runCommand "${app.name}-x-de-${version}"
          {
            nativeBuildInputs = [
              pkgs.nodejs_24
              pkgs.esbuild
            ];
            npmDeps = npm_deps pkgs app;
            allowedReferences = [ ];
            passthru.tests.daemon =
              pkgs.runCommand "${app.name}-x-de-daemon" { nativeBuildInputs = [ pkgs.nodejs_24 ]; }
                ''
                  export HOME=$TMPDIR ${app.env_prefix}_DB=$TMPDIR/app.db ${app.env_prefix}_SOCKET=$TMPDIR/daemon.sock
                  # As X-DE's worker has them when X-App starts the daemon by itself, through the launcher.
                  export ELECTRON_RUN_AS_NODE=1 WPE_NODE_NODE=$(command -v node)
                  node ${./x_de_package.mjs} start ${x_de} ${x_de}/bin/${name}
                  touch $out
                '';
            meta = {
              description = "${app.display_name} for X-DE, on any processor";
              license = lib.licenses.gpl3Plus;
            };
          }
          ''
            export HOME=$TMPDIR
            mkdir -p $out/lib $out/share/wpe-node
            cp -r --no-preserve=mode ${built}/lib/${name} $out/lib/${name}
            cp -r --no-preserve=mode ${built}/share/wpe-node/preloads $out/share/wpe-node/preloads
            cd $out/lib/${name}
            ${trim_steps}
            node ${./x_de_package.mjs} finish $out ${lib.escapeShellArg app.display_name}
            node ${./x_de_package.mjs} check ${built} $out
          '';
    in
    if (app.native_modules or [ ]) != [ ] then
      throw "${app.display_name} has no package for X-DE: x_de is one package for every processor, and its native_modules (${lib.concatStringsSep ", " app.native_modules}) are built for one."
    else
      x_de;

  # ── NixOS ──────────────────────────────────────────────────────────────────

  # services.<name>: the web server under a dynamic user, its data in /var/lib/<name>, its admins from a file.
  module =
    self: app:
    {
      config,
      lib,
      pkgs,
      ...
    }:
    let
      cfg = config.services.${app.name};
      inherit (lib)
        literalExpression
        mkEnableOption
        mkIf
        mkOption
        types
        ;

      state_name = app.state_name or app.name;
      state_directory = "/var/lib/${state_name}";

      # programs.<name>'s desktop app, wrapped to listen on syncPort so the firewall and the app agree.
      has_desktop = app.desktop or true;
      desktop_cfg = config.programs.${app.name};
      desktop_package =
        if desktop_cfg.syncPort == null then
          desktop_cfg.package
        else
          pkgs.symlinkJoin {
            name = "${desktop_cfg.package.name}-sync-port-${toString desktop_cfg.syncPort}";
            paths = [ desktop_cfg.package ];
            nativeBuildInputs = [ pkgs.makeWrapper ];
            postBuild = ''
              wrapProgram $out/bin/${app.name}-desktop --set ${app.env_prefix}_PEER_PORT ${toString desktop_cfg.syncPort}
            '';
            meta = desktop_cfg.package.meta or { };
          };

      config_file = (pkgs.formats.json { }).generate "${app.name}.json" (
        {
          database = "${cfg.dataDir}/${app.database_file}";
          backups_folder = "${cfg.dataDir}/backups";
        }
        # The app's own keys, such as a folder of its own in the data folder.
        // (app.server_config or (_: { })) cfg.dataDir
        // lib.optionalAttrs (cfg.syncAddress != null) { sync_address = cfg.syncAddress; }
        // lib.optionalAttrs (!cfg.announceOnNetwork) { announce_on_network = false; }
        // lib.optionalAttrs (cfg.notifyChannels != [ ]) { notify_channels = cfg.notifyChannels; }
        // cfg.settings
      );
    in
    {
      options.services.${app.name} = {
        enable = mkEnableOption "${app.display_name}, ${app.module_description}";

        package = mkOption {
          type = types.package;
          default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
          defaultText = literalExpression "${app.name} (from flake)";
          description = "The ${app.display_name} package to use.";
        };

        host = mkOption {
          type = types.str;
          default = "127.0.0.1";
          description = "Address the page, API and sync listen on.";
        };

        port = mkOption {
          type = types.port;
          default = app.port;
          description = "Port the page, API and sync listen on.";
        };

        https = {
          certFile = mkOption {
            type = types.nullOr types.str;
            default = null;
            example = "/var/lib/acme/notes.example.org/fullchain.pem";
            description = "PEM certificate to serve the page over https with, read through systemd's credentials; needs keyFile. Without it the page is plain http, which is fine on 127.0.0.1 behind a reverse proxy on this machine.";
          };
          keyFile = mkOption {
            type = types.nullOr types.str;
            default = null;
            example = "/var/lib/acme/notes.example.org/key.pem";
            description = "The certificate's PEM key, read through systemd's credentials.";
          };
        };

        syncAddress = mkOption {
          type = types.nullOr types.str;
          default = null;
          example = app.sync_example;
          description = "Where devices reach this server's sync, ending in /api/; without it devices can still pair from a code made on another device.";
        };
        announceOnNetwork = mkOption {
          type = types.bool;
          default = true;
          description = "Let the server make itself known on the local network: over mDNS, so the app's other devices find it and, once syncAddress is set, offer it when signing in, and to the router over UPnP, to open the sync port. False silences all of it, and the server then looks for no device either: give a device the server's address, or link it with a code from the server's page, and forward the sync port on the router yourself if devices away from home need it.";
        };

        syncPort = mkOption {
          type = types.nullOr types.port;
          default = app.sync_port or null;
          example = 23928;
          description = "Port this daemon's sync listens on for your other devices: TCP for computers, UDP for phones. Pick one from 10000 to 32767; the app's own sync port unless set.";
        };

        openFirewall = mkOption {
          type = types.bool;
          default = false;
          description = "Open the port in the firewall, and the sync port on TCP and UDP when one is set.";
        };

        notifyChannels = mkOption {
          type = types.listOf types.attrs;
          default = [ ];
          example = literalExpression ''[ { type = "ntfy"; url = "https://ntfy.sh"; topic = "my-devices"; } ]'';
          description = "Where the server's notices go beside its pages: ntfy, webhook, mail or Apprise entries, each secret read from a file.";
        };

        settings = mkOption {
          type = (pkgs.formats.json { }).type;
          default = { };
          example = literalExpression ''{ session_seconds = 3600; theme.scheme = "dark"; }'';
          description = "Keys added to the server's config file, such as the app's own settings; they win over the module's.";
        };

        adminsFile = mkOption {
          type = types.nullOr types.str;
          description = ''
            File holding the owner's password hash, made with `${app.name}-hash-password <file>`, or
            `${app.name}-hash-password <name> <file>` to name the owner as single sign-on or a reverse proxy names them.
            An install has one owner: a file with several lines signs in with the first. Null when the app's own module
            sets `<PREFIX>_PASSWORD_HASH_FILE`, such as to a file it writes as the server starts.
          '';
        };

        user = mkOption {
          type = types.nullOr types.str;
          default = null;
          example = "x-nix";
          description = ''
            A fixed account to run the server as, which the app's own module creates, for one other services or sudo
            rules name; null runs it as a dynamic user made for each start.
          '';
        };

        dataDir = mkOption {
          type = types.str;
          default = state_directory;
          defaultText = literalExpression ''"/var/lib/${state_name}"'';
          description = "Folder holding the database and its backups; one outside the state directory must exist and be the server's to write.";
        };

        sandbox = mkOption {
          type = types.bool;
          default = true;
          description = "Keep the server to its own state with systemd's sandbox; off for an app whose server runs commands as root through sudo.";
        };

        oidc = {
          issuer = mkOption {
            type = types.nullOr types.str;
            default = null;
            example = "https://auth.example.org";
            description = "OpenID Connect provider the sign-in page offers beside the password; null offers none.";
          };

          clientId = mkOption {
            type = types.str;
            default = app.name;
            description = "Client ID registered with the provider.";
          };

          clientSecretFile = mkOption {
            type = types.nullOr types.str;
            default = null;
            description = "File holding the client secret registered with the provider, read as a credential.";
          };

          redirectUrl = mkOption {
            type = types.nullOr types.str;
            default = null;
            example = "https://${app.name}.example.org/api/auth/oidc/callback";
            description = "Public URL of `/api/auth/oidc/callback`, exactly as registered with the provider.";
          };

          label = mkOption {
            type = types.str;
            default = "single sign-on";
            description = "What the sign-in button names, as in \"Sign in with <label>\".";
          };

          passwordSignIn = mkOption {
            type = types.bool;
            default = true;
            description = "Whether a name and password still sign in beside the provider; false offers the provider alone.";
          };

          usernameClaim = mkOption {
            type = types.str;
            default = "preferred_username";
            description = "ID token claim holding the name of whoever signed in; only the owner the admins file names (a bare hash: `admin`, or the config's `admin_name`) is let in.";
          };
        };
      };

      options.programs.${app.name} = lib.optionalAttrs has_desktop {
        enable = mkEnableOption "${app.display_name} as a desktop app with its own copy of the data";

        package = mkOption {
          type = types.package;
          default = self.packages.${pkgs.stdenv.hostPlatform.system}.desktop;
          defaultText = literalExpression "${app.name}-desktop (from flake)";
          description = "The ${app.display_name} desktop package to use.";
        };

        syncPort = mkOption {
          type = types.nullOr types.port;
          default = app.sync_port or null;
          example = 23928;
          description = "Port the desktop app's sync listens on for your other devices, TCP for computers and UDP for phones, set through ${app.env_prefix}_PEER_PORT. It wins over a port saved in the app's Settings, which then shows it and cannot change it. The app's own sync port unless set; null leaves the port to Settings.";
        };

        openFirewall = mkOption {
          type = types.bool;
          default = false;
          description = "Open the sync port in the firewall on TCP and UDP, and mDNS (UDP 5353) so the app's other devices find this one.";
        };
      };

      config = lib.mkMerge [
        (mkIf (has_desktop && desktop_cfg.enable) {
          environment.systemPackages = [ desktop_package ];
          networking.firewall.allowedTCPPorts = mkIf (
            desktop_cfg.openFirewall && desktop_cfg.syncPort != null
          ) [ desktop_cfg.syncPort ];
          networking.firewall.allowedUDPPorts = mkIf desktop_cfg.openFirewall (
            [ 5353 ] ++ lib.optional (desktop_cfg.syncPort != null) desktop_cfg.syncPort
          );
        })
        (mkIf cfg.enable {
          assertions = [
            {
              assertion =
                cfg.oidc.issuer == null || (cfg.oidc.clientSecretFile != null && cfg.oidc.redirectUrl != null);
              message = "services.${app.name}.oidc.issuer is set, so oidc.clientSecretFile and oidc.redirectUrl must be too.";
            }
            {
              assertion = cfg.oidc.passwordSignIn || cfg.oidc.issuer != null;
              message = "services.${app.name}.oidc.passwordSignIn is off, so oidc.issuer must be set, or no one could sign in.";
            }
            {
              assertion = (cfg.https.certFile == null) == (cfg.https.keyFile == null);
              message = "services.${app.name}.https needs both certFile and keyFile, or neither.";
            }
          ];

          systemd.services.${app.name} = {
            description = app.display_name;
            wantedBy = [ "multi-user.target" ];
            after = [ "network.target" ];

            environment = {
              "${app.env_prefix}_CONFIG" = toString config_file;
              "${app.env_prefix}_HOST" = cfg.host;
              "${app.env_prefix}_PORT" = toString cfg.port;
            }
            // lib.optionalAttrs (cfg.syncPort != null) {
              "${app.env_prefix}_PEER_PORT" = toString cfg.syncPort;
            }
            // lib.optionalAttrs (cfg.adminsFile != null) {
              "${app.env_prefix}_PASSWORD_HASH_FILE" = "%d/admins";
            }
            // lib.optionalAttrs (cfg.https.certFile != null) {
              "${app.env_prefix}_HTTPS_CERT_FILE" = "%d/https-cert";
              "${app.env_prefix}_HTTPS_KEY_FILE" = "%d/https-key";
            }
            // lib.optionalAttrs (cfg.oidc.issuer != null) {
              "${app.env_prefix}_OIDC_ISSUER" = cfg.oidc.issuer;
              "${app.env_prefix}_OIDC_CLIENT_ID" = cfg.oidc.clientId;
              "${app.env_prefix}_OIDC_CLIENT_SECRET_FILE" = "%d/oidc-client-secret";
              "${app.env_prefix}_OIDC_REDIRECT_URL" = cfg.oidc.redirectUrl;
              "${app.env_prefix}_OIDC_LABEL" = cfg.oidc.label;
              "${app.env_prefix}_OIDC_USERNAME_CLAIM" = cfg.oidc.usernameClaim;
              "${app.env_prefix}_PASSWORD_SIGN_IN" = if cfg.oidc.passwordSignIn then "on" else "off";
              # Node trusts only its own bundled roots, so a provider signed by a private CA fails without the system's bundle
              NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";
            };

            serviceConfig = {
              ExecStart = lib.getExe cfg.package;
              DynamicUser = cfg.user == null;
              StateDirectory = state_name;
              StateDirectoryMode = "0700";
              LoadCredential =
                lib.optional (cfg.adminsFile != null) "admins:${cfg.adminsFile}"
                ++ lib.optional (
                  cfg.oidc.issuer != null && cfg.oidc.clientSecretFile != null
                ) "oidc-client-secret:${cfg.oidc.clientSecretFile}"
                ++ lib.optionals (cfg.https.certFile != null) [
                  "https-cert:${cfg.https.certFile}"
                  "https-key:${cfg.https.keyFile}"
                ];
              Restart = "on-failure";
              RestartSec = "5s";
              UMask = "0077";
            }
            // lib.optionalAttrs (cfg.user != null) {
              User = cfg.user;
              Group = cfg.user;
            }
            // lib.optionalAttrs cfg.sandbox (
              {
                CapabilityBoundingSet = "";
                LockPersonality = true;
                NoNewPrivileges = true;
                PrivateDevices = true;
                ProtectClock = true;
                ProtectControlGroups = true;
                ProtectHome = true;
                ProtectHostname = true;
                ProtectKernelLogs = true;
                ProtectKernelModules = true;
                ProtectKernelTunables = true;
                ProtectSystem = "strict";
                # AF_NETLINK lets os.networkInterfaces() list the host's addresses, which mDNS peer discovery reads.
                RestrictAddressFamilies = [
                  "AF_INET"
                  "AF_INET6"
                  "AF_NETLINK"
                  "AF_UNIX"
                ];
                RestrictNamespaces = true;
                RestrictRealtime = true;
                SystemCallArchitectures = "native";
                SystemCallFilter = [ "@system-service" ];
              }
              // lib.optionalAttrs (cfg.dataDir != state_directory) { ReadWritePaths = [ cfg.dataDir ]; }
            );
          };

          networking.firewall.allowedTCPPorts = mkIf cfg.openFirewall (
            [ cfg.port ] ++ lib.optional (cfg.syncPort != null) cfg.syncPort
          );
          networking.firewall.allowedUDPPorts = mkIf (cfg.openFirewall && cfg.syncPort != null) [
            cfg.syncPort
          ];
        })
      ];
    };

  # ── Shells ─────────────────────────────────────────────────────────────────

  # Node, git and, for a desktop app, nixpkgs' Electron in place of the npm one, which cannot run on NixOS.
  shell =
    pkgs: app:
    let
      electron = app.electron or pkgs.electron_45;
      desktop = app.desktop or true;
    in
    pkgs.mkShell {
      packages = [
        pkgs.nodejs_24
        pkgs.git
      ]
      ++ pkgs.lib.optional desktop electron
      ++ (app.shell_packages or [ ]);

      shellHook = pkgs.lib.optionalString desktop ''
        # VSCode's terminal exports this, which makes Electron run as bare node and die on the ESM main.
        unset ELECTRON_RUN_AS_NODE
        export ELECTRON_SKIP_BINARY_DOWNLOAD=1
        export ELECTRON_OVERRIDE_DIST_PATH="${electron}/libexec/electron"
        export ELECTRON_EXEC_PATH="${electron}/bin/electron"
      '';
    };

  # For the phone app: `nix develop ./nix#android`, then `npm run build:android` and `cd android && ./gradlew assembleDebug`.
  # The Android SDK is unfree and needs its license accepted, so only these shells use that package set.
  android_shell = nixpkgs: system: android_shell_with nixpkgs system { } [ ];

  # The Android shell plus an emulator, for trying the phone app without a phone: `<name>-emulator` starts an Android 36
  # emulator, its virtual device kept in ~/.local/share/<name>/avd, and `<name>-emulator-install` builds the app, then
  # installs and opens it on the emulator only, never on a connected phone. The app's id comes from capacitor.config.json.
  android_emulator_shell =
    nixpkgs: system: app:
    let
      android_pkgs = android_packages nixpkgs system;
      sdk_options = {
        includeEmulator = true;
        includeSystemImages = true;
        systemImageTypes = [ "google_apis" ];
        abiVersions = [ "x86_64" ];
      };
      sdk =
        (android_pkgs.androidenv.composeAndroidPackages (android_sdk_options // sdk_options)).androidsdk;
      app_id =
        app.app_id or (builtins.fromJSON (builtins.readFile (app.src + "/capacitor.config.json"))).appId;
      emulator = android_pkgs.writeShellApplication {
        name = "${app.name}-emulator";
        runtimeInputs = [ sdk ];
        text = ''
          export ANDROID_HOME="${sdk}/libexec/android-sdk"
          export ANDROID_SDK_ROOT="$ANDROID_HOME"
          export ANDROID_AVD_HOME="''${ANDROID_AVD_HOME:-''${XDG_DATA_HOME:-$HOME/.local/share}/${app.name}/avd}"
          mkdir -p "$ANDROID_AVD_HOME"

          if [ ! -d "$ANDROID_AVD_HOME/${app.name}.avd" ]; then
            echo no | avdmanager create avd --name ${app.name} \
              --package "system-images;android-36;google_apis;x86_64" --device pixel_7 \
              --path "$ANDROID_AVD_HOME/${app.name}.avd"
            printf 'hw.keyboard = yes\nhw.gpu.enabled = yes\n' >> "$ANDROID_AVD_HOME/${app.name}.avd/config.ini"
          fi

          emulator -avd ${app.name} -port 5554 -no-boot-anim "$@" &
          adb -s emulator-5554 wait-for-device
          until [ "$(adb -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do
            sleep 2
          done
          echo "${app.name} emulator is ready as emulator-5554"
          wait
        '';
      };
      install = android_pkgs.writeShellApplication {
        name = "${app.name}-emulator-install";
        runtimeInputs = [ sdk ];
        text = ''
          npm run build:android
          (cd android && ./gradlew assembleDebug)
          adb -s emulator-5554 install -r android/app/build/outputs/apk/debug/app-debug.apk
          adb -s emulator-5554 shell am start -n ${app_id}/.MainActivity
        '';
      };
    in
    android_shell_with nixpkgs system sdk_options [
      emulator
      install
    ];
}
