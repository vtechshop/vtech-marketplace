# Web security headers for khirana.in (prepared, NOT applied)

**Status:** prepared in SaaS slice S1. **Nothing here is live.** The snippet below is not in `client/public/.htaccess`: that file ships with every web deploy, and a header mistake there can take the whole site down. The owner applies these headers, as a separate, reviewed step.

## Why

- Since the move off Vercel, khirana.in is served by Apache on Hostinger.
- `client/public/.htaccess` sets **no** security headers: no Content-Security-Policy, HSTS, X-Frame-Options, nosniff or Referrer-Policy.
- The API sends its own headers through helmet. `server/src/app.js` leaves CSP off because the API serves JSON only; it expected the web host to send the CSP.
- Seller stores will live at `khirana.in/store/<slug>`. That is the **same origin** as checkout and the admin console. A CSP is the main backstop if any store content ever got script into a page.

## The snippet

It goes inside `client/public/.htaccess`, after the rewrite block.

```apache
<IfModule mod_headers.c>
  # Always safe on an HTTPS-only site.
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "strict-origin-when-cross-origin"
  Header always set X-Frame-Options "DENY"
  Header always set Permissions-Policy "camera=(), microphone=(), payment=(self \"https://checkout.razorpay.com\"), geolocation=(self)"

  # Step 1: REPORT-ONLY. The browser reports violations in the console and blocks nothing.
  Header always set Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://api.khirana.in https://*.razorpay.com; frame-src https://api.razorpay.com https://checkout.razorpay.com; object-src 'none'; base-uri 'self'; form-action 'self' https://api.razorpay.com; frame-ancestors 'none'"

  # Step 3 only: HSTS, after HTTPS is confirmed everywhere. Start short.
  # Header always set Strict-Transport-Security "max-age=86400"
</IfModule>
```

### Notes on the choices

| Directive | Why |
|---|---|
| `script-src 'self' https://checkout.razorpay.com` | The app's own bundle plus the Razorpay checkout script (`client/src/features/payments`). No inline script exists in `index.html`. |
| `style-src 'unsafe-inline'` | React and Tailwind set some inline `style` attributes. Tightening this needs a nonce, so it is a later step. |
| `img-src https:` | Product and banner images come from Cloudinary. Sponsored-space creatives may use any https image URL (the image field still allows any https host; only the *link* is now limited to the platform). This can be narrowed later to the Cloudinary host. |
| `font-src 'self'` | Fonts are self-hosted (`@fontsource-variable/*`). |
| `connect-src` | The API at `https://api.khirana.in`, plus Razorpay's own calls. |
| `frame-ancestors 'none'`, `X-Frame-Options DENY` | Nothing should frame khirana.in (clickjacking). Razorpay frames *its own* page inside ours, which these do not affect. |
| `Permissions-Policy geolocation=(self)` | Address entry may use the browser location (reverse geocoding exists). |

## Rollout (the owner's steps, in order)

1. **Check the Hostinger plan** supports `.htaccess` `Header` (mod_headers). Decision J from the SaaS plan. The `<IfModule>` wrapper means an unsupported module is skipped rather than causing an error.
2. **Apply with CSP in report-only.** Open the site, sign in, add to cart, pay with a test method, open the seller and admin pages. Watch the browser console for `Content-Security-Policy-Report-Only` violations and adjust the policy.
3. **After a clean week,** rename `Content-Security-Policy-Report-Only` to `Content-Security-Policy`.
4. **Then HSTS,** starting at `max-age=86400` (one day), then raising it. Do not add `includeSubDomains` or `preload` until every subdomain is confirmed HTTPS.

**Rollback:** remove the `<IfModule mod_headers.c>` block and redeploy.
