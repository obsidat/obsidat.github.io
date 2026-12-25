# atproto-obsidian-sync

**This plugin has not been security audited or battle-tested. Keep independent backups of your vault.**

Version 2 stores vault files in a personal AT Protocol space and requires a Spaces-enabled account and OAuth. Existing `io.github.obsidat.*` records from earlier versions are not migrated.

Create or join a vault in the plugin settings. Encryption is optional and chosen when the vault is created. Without encryption, the PDS host can read the vault; with encryption, losing the passphrase means losing access to its encrypted contents. Merge-base files are stored as plaintext in the local plugin directory even for encrypted vaults. Hidden files and folders are not synced, except for the Obsidian settings described below.

To add a device, run "Set up another device" on one that already syncs and copy the link to another computer, or scan the code with a phone or tablet. The page it opens installs the plugin, either with [BRAT](https://github.com/TfTHacker/obsidian42-brat) or as a ready-made vault to download, and connects it. The new device still has to sign in to your account. Keep the link and code private: for an encrypted vault they contain the key, so together with access to your account they are enough to read your notes. The link may also stay in the browser history of the new device.

Files are skipped, with a notice, if any part of their path contains `\ : * ? " < > |` or ends with a dot or space, because Windows or Android cannot create them. Rename them to sync them.

Each device can opt in to syncing app settings (including hotkeys and core plugins), appearance (including themes and CSS snippets), community plugins, and community plugin settings. The two plugin options require an encrypted vault, because the PDS host could otherwise supply code to run on your devices and read API keys stored in plugin settings. Individual plugins can be left out per device. A device that turns this on takes the vault's version of each file first; after that, the newest change wins. Files are copied to `config-backup` in the plugin directory before sync replaces or removes them, and the 10 most recent backups are kept. Most changes need an Obsidian reload to take effect. Devices with a different config folder name keep separate settings. Workspace layout and this plugin's own folder are never synced.

Automatic sync pushes local edits and polls for remote changes. Markdown and text changes can be merged; unresolved conflicts retain a separate copy. The protocol does not provide compare-and-swap for space writes, so simultaneous writes can still overwrite each other in the window after the plugin's pre-write check.

Sharing publishes selected files as public `blue.zio.atfile.upload` records. Do not share sensitive content. The viewer and OAuth metadata must be deployed to GitHub Pages before sign-in or public links work.

Build the plugin with `pnpm install && pnpm build`; run its tests with `pnpm test`. Build the standalone viewer with `cd spa && pnpm install && pnpm build`.

To release a version, run `pnpm version <patch|minor|major>` and push the commit and its tag. A workflow then builds the plugin and publishes the GitHub release that BRAT and the setup page install from.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
