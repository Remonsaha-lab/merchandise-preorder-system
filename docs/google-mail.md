# Send registration codes with Google Apps Script

Campus Supply sends a six-digit code when a new customer registers or requests another code. The Google account that deploys this script sends the messages. Customers only need their own inbox. No Gmail app password is required.

## 1. Create the script

1. Sign in to [Google Apps Script](https://script.google.com/home) with a Google account you control. Choose **New project** and name it **Campus Supply Email Service**.
2. Replace the default editor content in Code.gs with the complete contents of [Code.gs](../google-apps-script/Code.gs). Save.
3. Pick **initialize** in the function menu and click **Run**. Review the permissions and authorize sending email if you trust the pasted code. Keep the project private. The log should show how many recipients remain today. Do not run doPost manually.
4. Open **Project Settings → Script Properties**. Refresh if necessary. The script created **CAMPUS_SECRET**. Keep its 64-character value private and leave this tab open.

## 2. Deploy

1. Choose **Deploy → New deployment**, then choose **Web app** under the deployment type menu.
2. Choose **Execute as Me** and set **Who has access** to **Anyone** so the backend can send requests without an interactive Google session. If your organisation blocks this, consult its administrator. Never publish the secret or grant public editor access.
3. Click **Deploy**, complete authorization if prompted and copy the **Web app URL** ending in **/exec**. A deployment ID or test URL ending in /dev will not work. Opening the URL in a browser sends a GET request. This endpoint handles signed POSTs only.

## 3. Connect Campus Supply

From the repository root, run this in an interactive terminal on the computer running the backend.

```powershell
npm.cmd run mail:google
```

Paste the deployment URL, press Enter, then paste CAMPUS_SECRET at the hidden prompt and press Enter. Paste only the value. The command tests authentication and quota without sending email. It writes backend/.env.google only after a successful check. Git ignores this file. The local server reads it for each registration or resend, so you can leave the server running. A new installation needs the [normal project setup](../README.md#local-setup) including the database migrations.

## 4. Verify real delivery

1. Open [registration](http://127.0.0.1:5173/register) and use a new email address you control. If a registration is already waiting, select **Resend code** after the 60-second countdown ends. The previous local message is never forwarded.
2. Check inbox and spam for **Your Campus Supply verification code**. Enter the newest code within 10 minutes. Five incorrect guesses require another code.
3. Select **Verify account**, then sign in. A successful setup check verifies the connection. Only an email arriving in your inbox confirms delivery.

## Operations

- The script accepts only signed requests with a recent timestamp. It rejects repeated delivery IDs and fixes the sender name, subject and content. No user password is sent to Google.
- Run `npm run mail:check -w backend` to check access and quota. For failures check Apps Script **Executions**, deployment access, system time, account quota and the configured secret. After editing Code.gs, update **Deploy → Manage deployments → Edit → New version → Deploy**. If the secret leaks, delete CAMPUS_SECRET in Script Properties, run initialize again and reconnect the backend.
- Google currently lists 100 recipients per day for consumer accounts and 1,500 for Google Workspace, subject to account restrictions and changes. Resends consume quota too.
- Google takes precedence over SMTP for registration and resend only. With a configured Google sender, a delivery error does not fall back to a local file. Without Google, the existing SMTP or local mailbox applies. Password resets and receipt emails retain their original delivery path. Production requires the existing SMTP and HTTPS configuration for those features. Set CAMPUS_SCRIPT_URL and CAMPUS_SECRET in the production server's secret management system. Environment variables take precedence over the local file.
- [Web apps](https://developers.google.com/apps-script/guides/web) · [Script properties](https://developers.google.com/apps-script/guides/properties) · [MailApp](https://developers.google.com/apps-script/reference/mail/mail-app) · [Quotas](https://developers.google.com/apps-script/guides/services/quotas)
