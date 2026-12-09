# MO Tunnel

A restricted reverse proxy for the MO ESHQ iOS app. It only fetches HTTPS resources from al3sk.online and www.al3sk.online; it is not a general-purpose proxy or device-wide VPN.

## Run
`npm start`

## Health
`/health`

## Source
`/tunnel/`

Set the iOS app's WKWebView start URL to the deployed service's `/tunnel/` route after verifying the service.
