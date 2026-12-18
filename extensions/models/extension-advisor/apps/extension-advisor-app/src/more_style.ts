// Styles for the three design idioms. Kept out of main.tsx so each idiom's
// typography can be read on its own.

export const MORE_STYLE = '<style>' +
  '.tu{display:grid;grid-template-columns:186px 1fr 34px;gap:12px;align-items:baseline;padding:7px 0}' +
  '.tun{font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;line-height:1.3}' +
  '.tr{position:relative;height:8px}' +
  '.tr i{position:absolute;top:1px;height:4px;background:var(--foreground)}' +
  '.tuc{font-size:10px;text-align:right;color:var(--muted-foreground);font-variant-numeric:tabular-nums}' +
  '.tunote{grid-column:2 / span 2;font-size:11px;color:var(--muted-foreground);line-height:1.4}' +
  '.tumm{display:grid;grid-template-columns:186px 1fr 34px;gap:12px;font-size:9.5px;letter-spacing:.08em;color:var(--muted-foreground);text-transform:uppercase;padding-bottom:4px}' +
  '.tuscale{display:flex;justify-content:space-between}' +
  '.ive{margin:0 0 26px;padding:34px 32px;border-radius:24px;background:linear-gradient(155deg,var(--card),var(--background));box-shadow:0 22px 48px -30px rgba(0,0,0,.6)}' +
  '.ivelab{font-size:10px;letter-spacing:.24em;text-transform:uppercase;color:var(--muted-foreground)}' +
  '.ive h2{margin:12px 0 10px;font-size:27px;line-height:1.15;font-weight:600;letter-spacing:-.012em}' +
  '.ive p{margin:0;font-size:13.5px;line-height:1.62;color:var(--muted-foreground);max-width:54ch}' +
  '.ivetags{margin-top:18px;display:flex;gap:9px;flex-wrap:wrap}' +
  '.ivetag{font-size:11.5px;padding:6px 12px;border-radius:999px;background:var(--background);border:1px solid var(--border)}' +
  '.rams{display:grid;grid-template-columns:184px 1fr;column-gap:20px}' +
  '.ramrow{grid-column:1 / span 2;display:grid;grid-template-columns:184px 1fr;column-gap:20px;padding:16px 0;border-top:1px solid var(--border)}' +
  '.ramk{font-size:9.5px;letter-spacing:.15em;text-transform:uppercase;color:var(--muted-foreground);line-height:1.5}' +
  '.ramh{font-size:14px;font-weight:600;margin:0 0 3px}' +
  '.ramv{font-size:13px;line-height:1.55}' +
  '.ramn{font-size:12px;color:var(--muted-foreground);margin:4px 0 0}' +
  '.tuspan{position:relative;display:block;min-height:26px;padding-top:8px;border-bottom:1px solid var(--border)}' +
  '.tuspan i{position:absolute;top:2px;height:5px;background:var(--foreground)}' +
  '.tuspan em{display:block;font-style:normal;font-size:11.5px;line-height:1.45;color:var(--muted-foreground);padding:4px 0 6px}' +
  '.ru{flex:1}' +
  '.rk{flex:1;display:flex;align-items:flex-end}' +
  '.rk i{display:block;width:100%;background:var(--foreground)}' +
  '.tun em{display:block;font-style:normal;font-size:9px;letter-spacing:.02em;text-transform:none;color:var(--muted-foreground);margin-top:1px}' +
  '.ivegrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(318px,1fr));gap:18px;align-items:start}' +
  '.ivelink{margin:12px 0 0}' +
  '.ivelink a{color:inherit}' +
  '</style>';

