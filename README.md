# chatgpt-edu

Use ChatGPT Edu in [OMP (Oh My Pi)](https://github.com/can1357/oh-my-pi).

## Install

Requires Node.js `>=22.18`.

```sh
omp plugin install https://github.com/adoreblvnk/chatgpt-edu
```

## Update

```sh
omp plugin upgrade chatgpt-edu
```

## Sign in

In OMP, run `/login` and choose **ChatGPT Edu**.

On first login, the plugin downloads Patchright Chromium if needed, opens
`https://chatgpt.com/`, and lets you sign in with your university SSO / MFA.
Close the Chromium window once ChatGPT loads.

If you have an existing ChatGPT profile but Chromium is unavailable, install it:

```sh
npx --prefix ~/.omp/plugins patchright install chromium
```

## Use

Select `chatgpt-edu/gpt-6` or `chatgpt-edu/gpt-5.6-sol` in `/model`, or launch
with:

```sh
omp --model chatgpt-edu/gpt-6
```

- **Auto-managed background bridge:** When you select a `chatgpt-edu/*` model,
  the extension spawns a headless Chromium bridge in the background
  (`127.0.0.1:4141`) and stops it automatically after 30 minutes of inactivity.
- **Temporary Chat:** Always enabled so conversations do not clutter your
  ChatGPT history while preserving multi-turn context in OMP.
- **Re-login:** Run `/login` → **ChatGPT Edu** anytime your session expires.

## Environment overrides

- `CHATGPT_EDU_PROFILE` (default `~/.chatgpt-edu/profile`)
- `CHATGPT_EDU_HEADLESS=0` (show the Chromium window for debugging or Cloudflare
  checks)
- `CHATGPT_EDU_IDLE_MINUTES` (default `30`)
