#!/bin/sh
set -eu
docker exec tomcrm-prod-app-1 node -e '
const token = process.env.TOM_BILLING_JOB
if (!token) process.exit(1)
fetch("http://127.0.0.1:3000/api/aglabs/billing/reconcile",{
 method:"POST",headers:{Authorization:"Bearer "+token}
}).then(r=>{if(!r.ok)throw Error("billing job "+r.status)})
'