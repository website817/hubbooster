#!/usr/bin/env bash
# Run from the project folder:  bash install.sh
set -e
[ -f worker/index.js ] || { echo "Run this inside the hubbooster folder."; exit 1; }

if ! grep -q "guest.js" worker/index.js; then
  sed -i "1i import {guestRoutes} from './guest.js';" worker/index.js
  cat > /tmp/hook.txt <<'HOOK'
  if(path==='/api/guest-order'||path==='/api/track'){const r=await guestRoutes(request,env,path,request.method,json);if(r)return r;}
HOOK
  sed -i "/await adminRoutes(request/r /tmp/hook.txt" worker/index.js
fi

if ! grep -q "guest_contacts" database/schema.sql; then
  { echo; cat database/guest.sql; } >> database/schema.sql
fi

echo "guestRoutes lines in worker/index.js (expect 2): $(grep -c guestRoutes worker/index.js)"
git add -A
git commit -m "New homepage, orders without account, admin price control"
git push origin main
echo "Done. Check the deploy with: gh run list --repo website817/hubbooster --limit 1"
