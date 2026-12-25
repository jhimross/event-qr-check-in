# Event QR check-in

Import attendees, give each one a QR code, scan it at the door and print their name tag.

## Start

Needs Node 22.13 or newer.

```sh
npm install
npm start
```

Open http://localhost:4310. Everything is stored in `data/checkin.db`. To move the event to another computer, stop the app and copy the `data` folder.

### Backups

The app copies its database to `data/backups` when it starts, and every 10 minutes while things are changing. It keeps the newest 40. To go back to one: stop the app, delete `checkin.db`, `checkin.db-wal` and `checkin.db-shm` from `data`, copy the backup there, rename it to `checkin.db`, and start the app. The copies are on the same disk, so save one elsewhere before a big event.

## Event day

1. **Attendees**: import a Google Sheet (shared as "Anyone with the link") or a spreadsheet file, or add people by hand. Importing again updates people and keeps their QR codes. People are matched by email and name, or by name and company when there is no email.
2. **Label design**: pick the label size loaded in your printer, arrange the design, and print a test label.
3. **Emails**: send everyone their QR code. Or save them one at a time, download them all as a zip, or export a CSV with a QR link per person for a mail merge.
4. **Check-in**: use the camera, a USB or Bluetooth handheld scanner, or search by name.

## Emailing QR codes

On the **Emails** page, connect the account to send from, write the message, send yourself a test, then send to everyone not emailed yet. You can also select people on the Attendees page.

- **Gmail or Google Workspace** needs an app password (https://myaccount.google.com/apppasswords), which requires 2-Step Verification. Google limits how many emails an account can send per day; if you hit the limit, sending stops and you can continue later with the people who are left.
- **Other services** work through SMTP.

The password is stored in `data/mail-account.json`, readable only by your user account on this computer. It is not in the database or its backups. Closing the app stops a mailing in progress; start it again to send to the rest.

## Attendee fields

On the **Settings** page you can add, rename, reorder, hide and remove the details kept for each attendee, turn a field into a dropdown, make it required on the form, and choose which ones show in the list. Renaming a field you added also updates the label design and the email message. Removing one deletes what was entered in it for everyone. "Required" applies to the form, not to imports.

## Printing

### Default printer (no print dialog)

On the **Printer** page, choose a printer installed on the computer running this app, and the paper loaded in it. Labels then go straight to that printer from every device, phones included. The paper starts at 80 × 50 mm. "Same as the label design" suits rolls and die-cut labels; otherwise the label prints at its real size in the middle of the paper, turned if that is the only way it fits, and shrunk only if it is too big.

This works on macOS and Linux. When the app is hosted online it cannot see your printers, so use the print dialog or a print station instead.

### Print dialog

In the print dialog, choose the label printer, the matching paper size, margins "None" and scale 100%.

To print with no dialog, set the label printer as the system default, quit Chrome, and start it with:

```sh
open -a "Google Chrome" --args --kiosk-printing http://localhost:4310/#checkin
```

## Other devices, and QR links attendees can open

Set `ADMIN_PASSCODE` (copy `.env.example` to `.env`), then serve the app over HTTPS, either with a tunnel to port 4310 or on a server with a persistent disk (set `HOST=0.0.0.0`, and `DATA_DIR` to that disk). Browsers only allow the camera over HTTPS or on localhost. Attendees' `/ticket/...` pages need no passcode; everything else does. 

The quickest tunnel is Cloudflare's (`brew install cloudflared`):

```sh
npm start                                          # first terminal
cloudflared tunnel --url http://localhost:4310     # second terminal, prints an https address
```

Open that address on each phone and enter the passcode. The address changes every time the tunnel starts. QR codes keep working because they do not contain it, but `/ticket/...` links do, so only send links from a permanent address.

### Several devices, one label printer

On **Check-in**, set "Labels from this device" to:

- **Print here, and for all devices (print station)** on the computer with the label printer. Keep that page open and in front.
- **Send to the print station** on each phone or tablet (already the default on touch screens).

Labels wait in a queue if the station is off. With two stations, each label prints on whichever is free first.

## Development

`npm run dev` serves the front end with live reload at http://localhost:4311. `npm test` runs the server tests.
