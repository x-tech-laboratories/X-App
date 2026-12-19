# Instructions for AI agents

## X-Tech standards

- Follow the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
  [Design Guidelines](https://x-tech-laboratories.github.io/standards/design/), whose source is `src/content/docs/standards/`
  in [x-tech-laboratories.github.io](https://github.com/x-tech-laboratories/x-tech-laboratories.github.io). Ask before
  changing either, since a change applies to every X-app.
- Use [X-App](https://github.com/x-tech-laboratories/X-App) and Halon ([X-Themes](https://github.com/x-tech-laboratories/X-Themes))
  before writing your own code: check the module table in the X-App README first.
- A feature another app could use belongs in X-App, or Halon for styling, with tests and a README row. If that is out
  of reach, open an issue for it in X-App.

## Releases

- A change that deprecates something says so in its commit body as `Deprecated: <what>, use <instead>`, and a breaking
  change marks its title with `!`, so the release notes and `x-app-upgrade` tell every app what to change.
- X-App is at 0.x. Until 1.0, a breaking change (a commit whose title carries `!`) raises the minor part of the
  version in `package.json` (0.221.x to 0.222.0), and every other change, a new feature included, raises the patch part
  (0.221.2 to 0.221.3). So a new minor version always means an app has something to change, and a patch never does.
- The agent package, `packages/agent`, has its own version, raised by the same rule and only when the agent package
  itself changes. X-App's exact dependency on it is raised in the same pull request.
