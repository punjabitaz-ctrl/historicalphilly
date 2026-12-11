// The admin page. Plain HTML and JavaScript; every value from the database is escaped before display.
export const ADMIN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Historical Philly admin</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f7f3ee;color:#222}header{background:#2b2420;color:#f7f3ee;padding:14px 22px;display:flex;justify-content:space-between;align-items:center}
nav{display:flex;gap:6px;flex-wrap:wrap;padding:12px 22px;background:#ece4da}nav button{border:0;background:none;padding:8px 12px;cursor:pointer;border-radius:6px;font:inherit}nav button.on{background:#fff;font-weight:600}
main{padding:22px;max-width:1200px}section{display:none}section.on{display:block}h2{margin:0 0 12px;font-size:1.2rem}h3{margin:22px 0 8px;font-size:1rem}
table{border-collapse:collapse;width:100%;background:#fff;margin-bottom:18px}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid #e4ddd3;vertical-align:top;font-size:14px}th{background:#faf7f3}
form{background:#fff;padding:14px;border-radius:8px;margin-bottom:18px;display:flex;flex-wrap:wrap;gap:10px;align-items:end}label{display:flex;flex-direction:column;font-size:13px;gap:3px}
input,select,textarea{font:inherit;padding:6px 8px;border:1px solid #cfc6ba;border-radius:6px}button.b{background:#8b2d1f;color:#fff;border:0;padding:8px 14px;border-radius:6px;cursor:pointer}button.l{background:none;border:0;color:#8b2d1f;cursor:pointer;text-decoration:underline}
.ok{color:#1d6b2f}.warn{color:#a33}.pill{display:inline-block;padding:1px 8px;border-radius:9px;background:#eee;font-size:12px}.pill.confirmed{background:#d8efdc}.pill.conflict{background:#f6d0cc}.pill.hold{background:#fbeccc}
#msg{position:fixed;bottom:16px;right:16px;background:#2b2420;color:#fff;padding:10px 14px;border-radius:8px;display:none}code{word-break:break-all;font-size:12px}
</style></head><body>
<header><b>Historical Philly admin</b><span id="who"></span></header>
<nav id="tabs"></nav><main>
<section id="t-overview"><h2>Upcoming stays</h2><div id="bookings"></div><h3>Airbnb calendar sync</h3><div id="sync"></div><button class="b" onclick="post('sync',{}).then(load)">Sync Airbnb calendars now</button><h3>Recent activity</h3><div id="log"></div></section>
<section id="t-leads"><h2>Enquiries</h2><div id="leads"></div></section>
<section id="t-prices"><h2>Airbnb listing prices</h2><p>Enter the prices Airbnb guests see for each house. The website charges these less the direct discount, plus taxes.</p><div id="rates"></div>
<h3>Special prices for event nights</h3><form onsubmit="return sub(event,'override',f=>({house_id:f.house.value,from:f.from.value,to:f.to.value,nightly_cents:Math.round(f.price.value*100),note:f.note.value}))">
<label>House<select name="house"></select></label><label>First night<input type="date" name="from" required></label><label>Check-out (not priced)<input type="date" name="to" required></label><label>Nightly price $<input type="number" name="price" min="0" step="1" required></label><label>Note<input name="note" placeholder="Mummers Parade"></label><button class="b">Save</button></form><div id="overrides"></div></section>
<section id="t-blocks"><h2>Block dates</h2><form onsubmit="return sub(event,'block',f=>({house_id:f.house.value,start:f.start.value,end:f.end.value,note:f.note.value}))">
<label>House<select name="house"></select></label><label>From<input type="date" name="start" required></label><label>To (check-out)<input type="date" name="end" required></label><label>Note<input name="note" placeholder="Maintenance"></label><button class="b">Block</button></form><div id="blocks"></div></section>
<section id="t-houses"><h2>Houses and calendar links</h2><p>Paste each Airbnb calendar export link here (Airbnb: Calendar, Availability, Connect calendars, Export). Then copy the "Import into Airbnb" link into the same Airbnb screen.</p><div id="houses"></div></section>
<section id="t-settings"><h2>Settings</h2><div id="settings"></div></section>
</main><div id="msg"></div>
<script>
const TABS=[["overview","Overview"],["leads","Enquiries"],["prices","Prices"],["blocks","Blocked dates"],["houses","Houses"],["settings","Settings"]];
const E=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const $=id=>document.getElementById(id);const money=c=>c==null?"":"$"+(c/100).toLocaleString("en-US",{minimumFractionDigits:2});
let D;
function show(t){document.querySelectorAll("section").forEach(s=>s.classList.toggle("on",s.id==="t-"+t));document.querySelectorAll("nav button").forEach(b=>b.classList.toggle("on",b.dataset.t===t));}
$("tabs").innerHTML=TABS.map(([k,v])=>'<button data-t="'+k+'" onclick="show(\\''+k+'\\')">'+v+'</button>').join("");show("overview");
function toast(t){const m=$("msg");m.textContent=t;m.style.display="block";setTimeout(()=>m.style.display="none",3500);}
async function post(path,body){const r=await fetch("/admin/api/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const d=await r.json().catch(()=>({}));toast(d.ok?"Saved":(d.error||"Something went wrong"));return d;}
function sub(e,path,fn){e.preventDefault();post(path,fn(e.target)).then(d=>{if(d.ok){e.target.reset();load();}});return false;}
const table=(cols,rows)=>rows.length?'<table><tr>'+cols.map(c=>'<th>'+E(c[0])+'</th>').join("")+'</tr>'+rows.map(r=>'<tr>'+cols.map(c=>'<td>'+c[1](r)+'</td>').join("")+'</tr>').join("")+'</table>':'<p>None.</p>';
const hname=id=>E((D.houses.find(h=>h.id===id)||{}).name||id);
async function load(){
 const r=await fetch("/admin/api/overview");if(!r.ok){document.body.innerHTML="<p style='padding:22px'>Not signed in.</p>";return;}D=await r.json();
 $("who").textContent=D.admin;
 document.querySelectorAll("select[name=house]").forEach(s=>s.innerHTML=D.houses.map(h=>'<option value="'+E(h.id)+'">'+E(h.name)+'</option>').join(""));
 $("bookings").innerHTML=table([["House",b=>hname(b.house_id)],["Dates",b=>E(b.checkin)+" → "+E(b.checkout)],["Guests",b=>E(b.guests)],["Guest",b=>E(b.guest_name)+'<br><a href="mailto:'+E(b.guest_email)+'">'+E(b.guest_email)+'</a> '+E(b.guest_phone)],["Total",b=>money(b.total_cents)],["Status",b=>'<span class="pill '+E(b.status)+'">'+E(b.status)+'</span>'],["",b=>b.status==="hold"?"":'<button class="l" onclick="cancelB(\\''+E(b.group_id)+'\\','+b.total_cents+')">Cancel…</button>']],D.bookings);
 $("sync").innerHTML=table([["House",s=>hname(s.house_id)],["Last good sync",s=>E(s.last_ok)],["Last error",s=>s.last_error?'<span class="warn">'+E(s.last_error)+' ('+E(s.last_error_at)+')</span>':'<span class="ok">none</span>']],D.sync);
 $("log").innerHTML=table([["When",l=>E(l.at)],["What",l=>E(l.kind)],["Ref",l=>E(l.ref)],["Detail",l=>'<code>'+E(l.detail)+'</code>']],D.log);
 $("leads").innerHTML=table([["Received",l=>E(l.created_at)],["From",l=>E(l.name)+'<br><a href="mailto:'+E(l.email)+'">'+E(l.email)+'</a> '+E(l.phone)],["Stay",l=>E(l.checkin)+(l.checkout?" → "+E(l.checkout):"")+(l.guests?"<br>"+E(l.guests)+" guests":"")+(l.houses?"<br>"+E(l.houses):"")],["Message",l=>E(l.message)+(l.source_page?'<br><small>from '+E(l.source_page)+'</small>':"")+(l.consent_marketing?'<br><small>OK to email offers</small>':"")],["Status",l=>'<select onchange="post(\\'lead-status\\',{id:\\''+E(l.id)+'\\',status:this.value})">'+["new","replied","quoted","booked","lost","spam"].map(s=>'<option'+(s===l.status?" selected":"")+'>'+s+'</option>').join("")+'</select>']],D.leads);
 $("rates").innerHTML=D.houses.map(h=>{const r=D.rates.find(x=>x.house_id===h.id)||{};return '<form onsubmit="return sub(event,\\'rates\\',f=>({house_id:\\''+E(h.id)+'\\',weekday_cents:Math.round(f.w.value*100),weekend_cents:Math.round(f.we.value*100),cleaning_cents:Math.round(f.c.value*100)}))"><b style="width:150px">'+E(h.name)+'</b><label>Sun–Thu night $<input type="number" name="w" min="0" step="1" required value="'+(r.weekday_cents!=null?r.weekday_cents/100:"")+'"></label><label>Fri–Sat night $<input type="number" name="we" min="0" step="1" required value="'+(r.weekend_cents!=null?r.weekend_cents/100:"")+'"></label><label>Cleaning fee $<input type="number" name="c" min="0" step="1" required value="'+(r.cleaning_cents!=null?r.cleaning_cents/100:"")+'"></label><button class="b">Save</button></form>';}).join("");
 $("overrides").innerHTML=table([["House",o=>hname(o.house_id)],["Night",o=>E(o.night)],["Price",o=>money(o.nightly_cents)],["Note",o=>E(o.note)],["",o=>'<button class="l" onclick="post(\\'override-delete\\',{house_id:\\''+E(o.house_id)+'\\',night:\\''+E(o.night)+'\\'}).then(load)">Remove</button>']],D.overrides);
 $("blocks").innerHTML=table([["House",b=>hname(b.house_id)],["Dates",b=>E(b.start)+" → "+E(b.end)],["Note",b=>E(b.note)],["",b=>'<button class="l" onclick="post(\\'block-delete\\',{id:\\''+E(b.id)+'\\'}).then(load)">Remove</button>']],D.blocks);
 $("houses").innerHTML=D.houses.map(h=>'<form onsubmit="return sub(event,\\'house\\',f=>({id:\\''+E(h.id)+'\\',airbnb_ical_url:f.u.value}))"><b style="width:150px">'+E(h.name)+'</b><label style="flex:1">Airbnb calendar export link '+(h.has_airbnb?'<span class="ok">(saved)</span>':'<span class="warn">(not set)</span>')+'<input name="u" placeholder="'+(h.has_airbnb?"Saved. Paste a new link to replace it":"https://www.airbnb.com/calendar/ical/….ics?s=…")+'"></label><button class="b">Save link</button><div style="width:100%">Import into Airbnb: '+(h.export_url?'<code>'+E(h.export_url)+'</code>':'<i>no link yet</i>')+' <button type="button" class="l" onclick="post(\\'house\\',{id:\\''+E(h.id)+'\\',new_export_token:true}).then(load)">'+(h.export_url?"Make a new link":"Create link")+'</button></div></form>').join("");
 const S=D.settings,keys=["booking_enabled","taxes_confirmed","direct_discount_pct","airbnb_guest_fee_pct","min_nights_weekend","min_nights_weekday","max_nights_online","min_lead_days","max_advance_days","hold_minutes","show_savings","terms_version","taxes","cancellation_policy"];
 $("settings").innerHTML=keys.map(k=>'<form onsubmit="return sub(event,\\'settings\\',f=>({key:\\''+k+'\\',value:f.v.value}))"><label style="flex:1">'+E(k)+(k==="taxes"||k==="cancellation_policy"?'<textarea name="v" rows="3">'+E(S[k])+'</textarea>':'<input name="v" value="'+E(S[k])+'">')+'</label><button class="b">Save</button></form>').join("");
}
async function cancelB(g,total){const v=prompt("Cancel this booking. Refund how much, in dollars? (0 for none; up to "+money(total)+")","0");if(v===null)return;const c=Math.round(parseFloat(v||"0")*100);if(!(c>=0))return toast("Enter a number");if(!confirm("Cancel the booking and refund "+money(c)+"?"))return;const d=await post("cancel",{group_id:g,refund_cents:c});if(d.ok)load();}
load();
</script></body></html>`;
