# chatgpt-edu

Use your ChatGPT Education (web-only / university SSO) subscription inside [OMP](https://github.com/can1357/oh-my-pi).

## Install

Requires Node.js `>=22.18` (for native TypeScript execution in the background browser worker).

```sh
omp install https://github.com/adoreblvnk/chatgpt-edu
```

Or from a local checkout:

```sh
cd ~/Documents/code/chatgpt-edu
npm install
omp install .
```

## Sign in

In OMP, run `/login` and choose **ChatGPT Edu**.

On first login, the plugin downloads Playwright Chromium if needed, opens `https://chatgpt.com/`, and lets you sign in with your university SSO / MFA. Close the Chromium window once ChatGPT loads.

## Use

Select `chatgpt-edu/gpt-6` or `chatgpt-edu/gpt-5.6-sol` in `/model`, or launch with:

```sh
omp --model chatgpt-edu/gpt-6
```

- **Auto-managed background bridge:** When you select a `chatgpt-edu/*` model, the extension spawns a headless Chromium bridge in the background (`127.0.0.1:4141`) and automatically stops it after 30 minutes of inactivity.
- **Temporary Chat:** Enabled by default so conversations do not clutter your ChatGPT history while preserving multi-turn context in OMP.
- **Status check:** Run `/chatgpt-status` in the TUI to inspect whether the bridge is active or idle.
- **Re-login:** Run `/login` → **ChatGPT Edu** anytime your SSO session expires.

## Environment overrides

- `CHATGPT_EDU_PORT` (default `4141`)
- `CHATGPT_EDU_HOST` (default `127.0.0.1`)
- `CHATGPT_EDU_PROFILE` (default `~/.chatgpt-edu/profile`)
- `CHATGPT_EDU_HEADLESS=0` (show the Chromium window for debugging or Cloudflare checks)
- `CHATGPT_EDU_TEMP_CHAT=0` (use saved chats instead of Temporary Chat)
- `CHATGPT_EDU_IDLE_MINUTES` (default `30` when auto-started)
