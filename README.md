# atproto-obsidian-sync

**NOTE: atproto-obsidian-sync has not been security audited or battle-tested. For production use, if you care about your data, I highly recommend you use something like SFTP to a secure server, or another backup tool such as Borg, Kopia, Rclone with encryption, Restic, etc. For syncing between your mobile and desktop devices, consider Syncthing or the official Obsidian sync functionality.**

**One limitation of atproto-obsidian-sync is your keys are stored in the database (in encrypted form), so if your passphrase is compromised, all your files are also compromised. Because of the open and public nature of records on the AT Protocol, key rotation probably wouldn't be too useful to prevent this kind of attack, as attackers can store copies of your encrypted data ahead of time.**

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
