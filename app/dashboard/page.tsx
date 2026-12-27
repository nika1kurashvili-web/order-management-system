"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase-browser";
import { Status } from "@/lib/types";
import { notifyCourierShipping, isExtraOrder } from "@/lib/sms";
import { RegionKey, regionKeys, regionLabels, regionOf } from "@/lib/regions";
import * as XLSX from "xlsx";
import {readAllOrders, readOrderItems} from "@/lib/paged-read";
import {exportPurchasePrices, purchasePriceLookup, tbilisiOrderDate} from "@/lib/order-export";
import { Role, canEditOrders, canViewReports, deliveryMethods, deliveryLabel, parseDeliveryFee, countsAsSale } from "@/lib/order-options";

const labels: Record<Status,string> = {
  current:"მიმდინარე", shipping:"გზაში", delivered:"ჩაბარებული",
  cancelled:"გაუქმებული", return_pending:"უნდა დაბრუნდეს",
  returned:"დაბრუნდა", exchange:"გადასაცვლელია"
};
const statuses = Object.keys(labels) as Status[];
// The day 30 days ago in Tbilisi time (UTC+4), as YYYY-MM-DD: the default start of the list.
function defaultFrom(){return new Date(Date.now()+4*3600*1000-30*86400*1000).toISOString().slice(0,10)}
// Shift a date range (YYYY-MM-DD) one step back (-1) or forward (+1). Whole calendar months
// (1st .. last day, one or more) move by that many months; any other range moves by its length in days.
function shiftRange(f:string,t:string,dir:number):[string,string]{
  const p=(n:number)=>String(n).padStart(2,"0");
  const last=(y:number,m:number)=>new Date(Date.UTC(y,m,0)).getUTCDate();
  const [fy,fm,fd]=f.split("-").map(Number),[ty,tm,td]=t.split("-").map(Number);
  if(fd===1&&td===last(ty,tm)){
    const n=(ty-fy)*12+tm-fm+1,a=fy*12+fm-1+dir*n,b=a+n-1;
    const ay=Math.floor(a/12),am=a%12+1,by=Math.floor(b/12),bm=b%12+1;
    return [`${ay}-${p(am)}-01`,`${by}-${p(bm)}-${p(last(by,bm))}`];
  }
  const span=Math.round((Date.parse(t+"T00:00:00Z")-Date.parse(f+"T00:00:00Z"))/86400000)+1;
  const add=(x:string)=>new Date(Date.parse(x+"T00:00:00Z")+dir*span*86400000).toISOString().slice(0,10);
  return [add(f),add(t)];
}
type Order={id:string;order_number:number;customer_name:string;customer_phone:string;total:number;delivery_fee:number;discount:number;payment_type?:string|null;customer_city?:string|null;delivery_method?:string|null;tracking_code:string|null;packed_at?:string|null;status:Status;created_at:string;created_by?:string;profiles?:{full_name:string|null}|null};
type Item={order_id:string;product_id?:string|null;variant_id?:string|null;product_name:string;variant_name?:string|null;quantity:number;unit_price:number;total_price:number};

export default function Dashboard(){
 const [orders,setOrders]=useState<Order[]>([]),[items,setItems]=useState<Item[]>([]),[loading,setLoading]=useState(true),[saving,setSaving]=useState<string|null>(null),[sendingOnway,setSendingOnway]=useState<string|null>(null);
 const [search,setSearch]=useState(""),[product,setProduct]=useState("all"),[statusSel,setStatusSel]=useState<Status[]>([]),[employee,setEmployee]=useState("all");
 const [dateFrom,setDateFrom]=useState(defaultFrom),[dateTo,setDateTo]=useState(""),[sort,setSort]=useState<"new"|"old">("new");
 const [page,setPage]=useState(1),[exporting,setExporting]=useState(false),[role,setRole]=useState<Role|"">(""); const pageSize=50;const [deliveryMethod,setDeliveryMethod]=useState("all"),[paymentFilter,setPaymentFilter]=useState("all"),[packedFilter,setPackedFilter]=useState("all"),[packing,setPacking]=useState<string|null>(null),[regionSel,setRegionSel]=useState<RegionKey[]>([]),[notice,setNotice]=useState("");const canEdit=canEditOrders(role),canPack=["admin","operator","manager"].includes(role),canReport=canViewReports(role);

 const loadedFrom=useRef(dateFrom); // earliest date (YYYY-MM-DD) already loaded; "" = everything
 async function load(since?:string){const from=since??loadedFrom.current;setLoading(true);try{const c=createClient();const {data:{user}}=await c.auth.getUser();if(!user){location.href="/login";return}const {data:profile}=await c.from("profiles").select("role,active").eq("id",user.id).single();const userRole=profile?.role||"";if(!["admin","operator","manager"].includes(userRole)||profile?.active!==true){setRole("");setOrders([]);setItems([]);return}setRole(userRole as Role);const os=await readAllOrders<Order>(c,"*,profiles(full_name)",userRole==="operator"?user.id:undefined,from?`${from}T00:00:00+04:00`:undefined);loadedFrom.current=from;setOrders(os);if(os.length){setItems(await readOrderItems<Item>(c,os.map(o=>o.id),"order_id,product_name,variant_name,quantity,unit_price,total_price"))}else setItems([])}catch(e){alert("შეკვეთების ჩატვირთვა ვერ მოხერხდა. შეამოწმე ინტერნეტი და სცადე ხელახლა.")}finally{setLoading(false)}}
 useEffect(()=>{load()},[]);
 // Only the last 30 days are loaded at first; choosing an earlier start date (or clearing it) loads more.
 useEffect(()=>{if(loadedFrom.current!==""&&(dateFrom===""||dateFrom<loadedFrom.current))void load(dateFrom)},[dateFrom]);
 useEffect(()=>{const message=sessionStorage.getItem("nexo-deleted-order");if(message){setNotice(message);sessionStorage.removeItem("nexo-deleted-order")}},[]);
 useEffect(()=>{setPage(1)},[search,product,statusSel,employee,dateFrom,dateTo,sort,deliveryMethod,paymentFilter,packedFilter,regionSel]);

 const employees=useMemo(()=>Array.from(new Set(orders.map(o=>o.profiles?.full_name).filter(Boolean) as string[])).sort(),[orders]);
 const products=useMemo(()=>Array.from(new Set(items.map(i=>i.product_name).filter(Boolean))).sort((a,b)=>a.localeCompare(b,"ka")),[items]);
 const itemsByOrder=useMemo(()=>{const m:Record<string,Item[]>={};items.forEach(i=>(m[i.order_id]??=[]).push(i));return m},[items]);
 const byFilters=useMemo(()=>orders.filter(o=>{const q=search.trim().toLowerCase(),d=new Date(o.created_at),f=dateFrom?new Date(dateFrom+"T00:00:00"):null,t=dateTo?new Date(dateTo+"T23:59:59.999"):null;
  const oi=itemsByOrder[o.id]||[];
  return(!q||String(o.order_number).includes(q)||(o.customer_name||"").toLowerCase().includes(q)||(o.customer_phone||"").toLowerCase().includes(q)||(o.tracking_code||"").toLowerCase().includes(q)||(o.profiles?.full_name||"").toLowerCase().includes(q)||oi.some(i=>(i.product_name||"").toLowerCase().includes(q)||(i.variant_name||"").toLowerCase().includes(q)))
  &&(product==="all"||oi.some(i=>i.product_name===product))
  &&(employee==="all"||o.profiles?.full_name===employee)&&(!f||d>=f)&&(!t||d<=t)&&(deliveryMethod==="all"||o.delivery_method===deliveryMethod)&&(paymentFilter==="all"||(o as any).payment_type===paymentFilter)&&(packedFilter==="all"||(packedFilter==="packed")===!!o.packed_at)&&(regionSel.length===0||regionSel.includes(regionOf(o.customer_city)))
 }),[orders,itemsByOrder,search,product,employee,dateFrom,dateTo,deliveryMethod,paymentFilter,packedFilter,regionSel]);
 // Status chips count the same set as the table: every filter EXCEPT the status itself.
 const filtered=useMemo(()=>byFilters.filter(o=>statusSel.length===0||statusSel.includes(o.status)).sort((a,b)=>sort==="new"?+new Date(b.created_at)-+new Date(a.created_at):+new Date(a.created_at)-+new Date(b.created_at)),[byFilters,statusSel,sort]);
 // Units sold of the filtered product: product dropdown = exact name; otherwise the search text when it matches item names.
 // Only orders that count as a sale (current/shipping/delivered) are summed; cancelled/returned/exchange units are shown apart.
 const unitStats=useMemo(()=>{const q=search.trim().toLowerCase();const byProduct=product!=="all";if(!byProduct&&!q)return null;const match=(i:Item)=>byProduct?i.product_name===product:((i.product_name||"").toLowerCase().includes(q)||(i.variant_name||"").toLowerCase().includes(q));let sold=0,soldOrders=0,other=0,any=false;filtered.forEach(o=>{const qty=(itemsByOrder[o.id]||[]).filter(match).reduce((s,i)=>s+Number(i.quantity||0),0);if(!qty)return;any=true;if(countsAsSale(o.status)){sold+=qty;soldOrders++}else other+=qty});return any?{sold,soldOrders,other}:null},[filtered,itemsByOrder,product,search]);
 const pages=Math.max(1,Math.ceil(filtered.length/pageSize)), visible=filtered.slice((page-1)*pageSize,page*pageSize);
 const sales=filtered.filter(o=>countsAsSale(o.status)).reduce((s,o)=>s+Number(o.total||0),0),delivered=filtered.filter(o=>o.status==="delivered").reduce((s,o)=>s+Number(o.total||0),0),inWay=filtered.filter(o=>o.status==="shipping").length;

 async function setPacked(o:Order,v:boolean){if(!canPack||packing)return;setPacking(o.id);try{const {error}=await createClient().rpc("nexo_set_packed",{p_order_id:o.id,p_packed:v});if(error)throw error;setOrders(x=>x.map(a=>a.id===o.id?{...a,packed_at:v?new Date().toISOString():null}:a))}catch(e:any){alert("მონიშვნა ვერ შეინახა: "+(e?.message||"შეამოწმე ინტერნეტი."))}finally{setPacking(null)}}
 async function quickSave(o:Order,patch:Partial<Order>){if(!canEdit)return;setSaving(o.id);try{const {error}=await createClient().from("orders").update(patch).eq("id",o.id);if(error)throw error;setOrders(x=>x.map(a=>a.id===o.id?{...a,...patch}:a));if(patch.status==="shipping"&&o.status!=="shipping"&&o.delivery_method==="private_courier")void notifyCourierShipping(createClient(),o.id)}catch(e:any){alert("ცვლილება ვერ შეინახა: "+(e?.message||"შეამოწმე ინტერნეტი."));await load()}finally{setSaving(null)}}
 async function sendOnway(o:Order){
  const easy=o.delivery_method==="easy",courier=easy?"Easy":"OnWay";if(sendingOnway||!canEdit||(o.delivery_method!=="onway"&&!easy))return;
  if(o.tracking_code){alert(`შეკვეთა #${o.order_number} უკვე გაგზავნილია ${courier}-ში. თრექინგი: ${o.tracking_code}`);return}
  if(!confirm(`გავაგზავნოთ შეკვეთა #${o.order_number} ${courier}-ში?`))return;
  setSendingOnway(o.id);
  try{
    const c=createClient();
    const {data:sess}=await c.auth.getSession();
    const token=sess.session?.access_token;
    if(!token){alert("სესია დასრულებულია. თავიდან შედი სისტემაში.");return}
    const res=await fetch(easy?"/api/easy/send":"/api/onway/send",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify({orderId:o.id})});
    const data=await res.json().catch(()=>({}));if(data.tracking)setOrders(current=>current.map(order=>order.id===o.id?{...order,tracking_code:data.tracking}:order));
    if(data.needDistrict){alert(data.error);window.location.href="/orders/"+o.id;return}
    if(!res.ok){const details=typeof data.details==="string"?data.details:JSON.stringify(data.details||"");throw new Error((data.error||courier+"-ში გაგზავნა ვერ მოხერხდა.")+(details?` — ${details}`:""))}
    alert(`შეკვეთა #${o.order_number} წარმატებით გაიგზავნა ${courier}-ში.`+(data.warning?` ${data.warning}`:""));
    await load();
  }catch(e:any){alert(e?.message||courier+"-ში გაგზავნა ვერ მოხერხდა.")}finally{setSendingOnway(null)}
 }
 const [syncing,setSyncing]=useState(false);
 useEffect(()=>{
  // Background catch-up with Easy: statuses missed by the webhook are pulled every 5 minutes while the dashboard is open.
  let stop=false;
  async function tick(){try{const c=createClient();const {data:sess}=await c.auth.getSession();const token=sess.session?.access_token;if(!token||stop)return;
   const res=await fetch("/api/easy/sync",{method:"POST",headers:{Authorization:`Bearer ${token}`}});if(!res.ok)return;const d=await res.json().catch(()=>null);
   if(d&&(d.delivered>0||d.return_pending>0)&&!stop)await load()}catch{}}
  const first=setTimeout(()=>void tick(),4000),timer=setInterval(()=>void tick(),5*60*1000);
  return()=>{stop=true;clearTimeout(first);clearInterval(timer)};
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[]);
 async function syncEasy(){
  if(syncing)return;setSyncing(true);
  try{
   const c=createClient();const {data:sess}=await c.auth.getSession();const token=sess.session?.access_token;
   if(!token){alert("სესია დასრულებულია. თავიდან შედი სისტემაში.");return}
   const res=await fetch("/api/easy/sync",{method:"POST",headers:{Authorization:`Bearer ${token}`}});
   const d=await res.json().catch(()=>({}));
   if(!res.ok)throw new Error(d.error||"სინქრონიზაცია ვერ მოხერხდა.");
   setNotice(`Easy სინქრონიზაცია: შემოწმდა ${d.checked}, ჩაბარდა ${d.delivered}, დასაბრუნებელი ${d.return_pending}, უცვლელი ${d.unchanged}`+(d.failed?`, შეცდომა ${d.failed}`:"")+(d.not_found?`, ვერ მოიძებნა ${d.not_found}`:"")+".");
   await load();
  }catch(e:any){alert(e?.message||"სინქრონიზაცია ვერ მოხერხდა.")}finally{setSyncing(false)}
 }
 async function exportProductsExcel(){
  if(!canReport){alert("Excel-ის ჩამოტვირთვა მხოლოდ Admin-ს ან მენეჯერს შეუძლია.");return}
  if(!filtered.length||exporting)return;setExporting(true);
  try{
   const ids=filtered.map(o=>o.id);
   const {data,error}=await createClient().from("order_items").select("order_id,product_name,variant_name,quantity,unit_price,total_price").in("order_id",ids);
   if(error)throw error;
   const grouped=new Map<string,{product_name:string;variant_name:string;unit_price:number;quantity:number;total:number}>();
   ((data||[]) as Item[]).forEach(i=>{
    const price=Number(i.unit_price||0),qty=Number(i.quantity||0);
    const lineTotal=Number(i.total_price ?? price*qty);
    // Price is part of the key intentionally: if the same product was sold at an edited/different price,
    // it appears on a separate row so the report preserves the actual sold price.
    const key=[i.product_name||"",i.variant_name||"",price].join("|||");
    const cur=grouped.get(key);
    if(cur){cur.quantity+=qty;cur.total+=lineTotal}
    else grouped.set(key,{product_name:i.product_name||"",variant_name:i.variant_name||"",unit_price:price,quantity:qty,total:lineTotal});
   });
   const rows=Array.from(grouped.values()).sort((a,b)=>a.product_name.localeCompare(b.product_name,"ka")||a.variant_name.localeCompare(b.variant_name,"ka")||a.unit_price-b.unit_price).map(x=>({
    "პროდუქტი":x.product_name,
    "ვარიანტი":x.variant_name,
    "ერთეულის ფასი (₾)":x.unit_price,
    "რაოდენობა":x.quantity,
    "ჯამი (₾)":Number(x.total.toFixed(2))
   }));
   const XLSX=await import("xlsx");
   const ws=XLSX.utils.json_to_sheet(rows);
   ws["!cols"]=[{wch:32},{wch:24},{wch:18},{wch:12},{wch:16}];
   const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,"პროდუქტები");
   XLSX.writeFile(wb,`products-summary-${new Date().toISOString().slice(0,10)}.xlsx`);
  }catch(e:any){alert("პროდუქტების Excel ვერ შეიქმნა: "+(e?.message||"უცნობი შეცდომა"))}finally{setExporting(false)}
 }
 async function copy(v:string){if(!v)return;await navigator.clipboard.writeText(v)}
 function clearFilters(){setSearch("");setProduct("all");setStatusSel([]);setPaymentFilter("all");setPackedFilter("all");setRegionSel([]);setEmployee("all");setDateFrom(defaultFrom());setDateTo("");setSort("new");setDeliveryMethod("all")}
 async function exportExcel(){
  if(!canReport){alert("Excel-ის ჩამოტვირთვა მხოლოდ Admin-ს ან მენეჯერს შეუძლია.");return}
  if(!filtered.length||exporting)return;setExporting(true);
  try{const c=createClient();const {includeCosts,costs}=await exportPurchasePrices(c);const unitCost=purchasePriceLookup(costs);const ids=filtered.map(o=>o.id),{data,error}=await c.from("order_items").select("order_id,product_id,variant_id,product_name,variant_name,quantity,unit_price,total_price").in("order_id",ids);if(error)throw error;const items=(data||[]) as Item[],rows:any[]=[];
   filtered.forEach(o=>{const oi=items.filter(i=>i.order_id===o.id),base={"შეკვეთის №":o.order_number,"მომხმარებელი":o.customer_name,"ტელეფონი":o.customer_phone,"თრექინგ კოდი":o.tracking_code||"","თანამშრომელი":o.profiles?.full_name||"","გადახდის მეთოდი":o.payment_type==="cod"?"კურიერთან":o.payment_type==="prepaid"?"წინასწარ":"","მიწოდების მეთოდი":deliveryLabel(o.delivery_method),"მიტანის საფასური":parseDeliveryFee(o.delivery_fee)??0,"ფასდაკლება (₾)":Number(o.discount||0),"შეკვეთის ჯამი (₾)":Number(o.total||0),"სტატუსი":labels[o.status],"თარიღი":tbilisiOrderDate(o.created_at)};
    if(oi.length<=5){const r:any={...base};for(let n=1;n<=5;n++){r[`პროდუქტი ${n}`]="";if(includeCosts)r[`შესყიდვის ფასი ${n}`]="";}oi.forEach((i,n)=>{r[`პროდუქტი ${n+1}`]=`${i.product_name}${i.variant_name?` — ${i.variant_name}`:""} (x${i.quantity}, ${Number(i.unit_price).toFixed(2)} ₾)`;if(includeCosts)r[`შესყიდვის ფასი ${n+1}`]=unitCost(i);});rows.push(r)}
    else oi.forEach((i,n)=>rows.push({...base,"პროდუქტის №":n+1,"პროდუქტი":i.product_name,"ვარიანტი":i.variant_name||"",...(includeCosts?{"შესყიდვის ფასი":unitCost(i)}:{}),"რაოდენობა":i.quantity,"ერთეულის ფასი (₾)":Number(i.unit_price),"პროდუქტის ჯამი (₾)":Number(i.total_price||0)}))
   });
   const ws=XLSX.utils.json_to_sheet(rows);ws["!cols"]=Array.from({length:XLSX.utils.decode_range(ws["!ref"]||"A1").e.c+1},()=>({wch:22}));const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,"შეკვეთები");if(includeCosts){const note=XLSX.utils.aoa_to_sheet([["შესყიდვის ფასები არის მიმდინარე ერთეულის ფასები ექსპორტის მომენტისთვის და არა შეკვეთის შექმნისას შენახული ისტორიული ფასები."],["ცარიელი უჯრა ნიშნავს, რომ შესყიდვის ფასი მიუწვდომელია, მათ შორის წაშლილი პროდუქტის/ვარიანტის შემთხვევაში."]]);note["!cols"]=[{wch:100}];XLSX.utils.book_append_sheet(wb,note,"განმარტება");}XLSX.writeFile(wb,`orders_${dateFrom||"all"}_${dateTo||"all"}.xlsx`)
  }catch(e){alert(e instanceof Error?e.message:"Excel-ის შექმნა ვერ მოხერხდა.")}finally{setExporting(false)}
 }
 return <><div className="simple-head"><div><h1>Dashboard</h1><p>შეკვეთების სწრაფი მართვა</p></div><div className="head-actions"><button className="light-btn" onClick={()=>void load()}>↻ განახლება</button>{role==="admin"&&<button className="light-btn" onClick={()=>void syncEasy()} disabled={syncing} title="Easy-დან ჩაბარებული სტატუსების წამოღება">{syncing?"სინქრონიზდება...":"⇄ Easy სტატუსები"}</button>}{canEdit&&<Link className="primary-btn" href="/orders/new">+ ახალი შეკვეთა</Link>}</div></div>
 {notice&&<div className="success-box" role="status">{notice}</div>}<p className="muted" style={{margin:"0 0 8px"}}>ნაჩვენებია შეკვეთები {dateFrom?dateFrom+"-დან":"დასაწყისიდან"}. ძველი შეკვეთებისთვის შეცვალე ან გაასუფთავე „როდიდან".</p><div className="simple-stats"><div className="stat"><span>სულ შეკვეთები</span><strong>{filtered.length}</strong></div>{canReport&&<div className="stat"><span>გაყიდვები</span><strong>{sales.toFixed(2)} ₾</strong></div>}{unitStats&&<div className="stat" title="გაყიდული ცალები გაფილტრულ შეკვეთებში (მიმდინარე, გზაში, ჩაბარებული). გაუქმებული/დაბრუნებული არ ითვლება."><span>რაოდენობა</span><strong>{unitStats.sold} ცალი</strong><small className="muted" style={{display:"block",fontSize:12,marginTop:2}}>{unitStats.soldOrders} შეკვეთაში{unitStats.other?` · +${unitStats.other} გაუქმ./დაბრ.`:""}</small></div>}<div className="stat"><span>გზაში</span><strong>{inWay}</strong></div>{canReport&&<div className="stat"><span>ჩაბარებული</span><strong>{delivered.toFixed(2)} ₾</strong></div>}</div>
 <div className="chips-card"><div className="chips-line"><span className="chips-label">სტატუსი</span><div className="status-chips"><button className={statusSel.length===0?"active":""} onClick={()=>setStatusSel([])}>ყველა <b>{byFilters.length}</b></button>{statuses.map(s=><button key={s} className={statusSel.includes(s)?"active":""} onClick={()=>setStatusSel(x=>x.includes(s)?x.filter(v=>v!==s):[...x,s])}>{labels[s]} <b>{byFilters.filter(o=>o.status===s).length}</b></button>)}</div></div><div className="chips-line"><span className="chips-label">რეგიონი</span><div className="status-chips" aria-label="რეგიონი"><button className={regionSel.length===0?"active":""} onClick={()=>setRegionSel([])}>ყველა რეგიონი</button>{regionKeys.map(k=><button key={k} className={regionSel.includes(k)?"active":""} onClick={()=>setRegionSel(x=>x.includes(k)?x.filter(v=>v!==k):[...x,k])}>{regionLabels[k]}</button>)}</div></div></div>
 <div className="simple-panel"><div className="panel-title"><div><h2>შეკვეთები</h2><span>{filtered.length} შედეგი · გვერდი {page}/{pages}</span></div></div>
 <div className="fbar">
  <div className="fb-search"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="№, სახელი, ტელეფონი, თრექინგი ან პროდუქტი..."/></div>
  <div className="fb-group"><div className="fb-title">ფილტრები</div><div className="fb-grid">
   <label className="fb-field"><span>მიწოდება</span><select aria-label="მიწოდების მეთოდი" value={deliveryMethod} onChange={e=>setDeliveryMethod(e.target.value)}><option value="all">ყველა მიწოდების მეთოდი</option>{Object.entries(deliveryMethods).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   <label className="fb-field"><span>გადახდა</span><select aria-label="გადახდა" value={paymentFilter} onChange={e=>setPaymentFilter(e.target.value)}><option value="all">ყველა გადახდა</option><option value="cod">კურიერთან გადახდა</option><option value="prepaid">წინასწარ გადახდილი</option></select></label>
   <label className="fb-field"><span>გამზადება</span><select aria-label="გამზადება" value={packedFilter} onChange={e=>setPackedFilter(e.target.value)}><option value="all">გამზადება: ყველა</option><option value="packed">გამზადებულია</option><option value="unpacked">არ არის გამზადებული</option></select></label>
   <label className="fb-field"><span>პროდუქტი</span><select value={product} onChange={e=>setProduct(e.target.value)}><option value="all">ყველა პროდუქტი</option>{products.map(p=><option key={p} value={p}>{p}</option>)}</select></label>
   {canReport&&<label className="fb-field"><span>თანამშრომელი</span><select value={employee} onChange={e=>setEmployee(e.target.value)}><option value="all">ყველა თანამშრომელი</option>{employees.map(e=><option key={e}>{e}</option>)}</select></label>}
   <label className="fb-field"><span>დალაგება</span><select value={sort} onChange={e=>setSort(e.target.value as any)}><option value="new">ახალი → ძველი</option><option value="old">ძველი → ახალი</option></select></label>
  </div></div>
  <div className="fb-group"><div className="fb-title">პერიოდი</div><div className="fb-dates"><button type="button" className="seg-btn" aria-label="წინა პერიოდი" title={dateFrom&&dateTo?"წინა პერიოდი":"ჯერ მიუთითე ორივე თარიღი"} disabled={!dateFrom||!dateTo} onClick={()=>{const [a,b]=shiftRange(dateFrom,dateTo,-1);setDateFrom(a);setDateTo(b)}}>←</button><label className="fb-field"><span>როდიდან</span><input type="date" value={dateFrom} max={dateTo||undefined} onChange={e=>setDateFrom(e.target.value)}/></label><span className="fb-dash">–</span><label className="fb-field"><span>როდემდე</span><input type="date" value={dateTo} min={dateFrom||undefined} onChange={e=>setDateTo(e.target.value)}/></label><button type="button" className="seg-btn" aria-label="შემდეგი პერიოდი" title={dateFrom&&dateTo?"შემდეგი პერიოდი":"ჯერ მიუთითე ორივე თარიღი"} disabled={!dateFrom||!dateTo} onClick={()=>{const [a,b]=shiftRange(dateFrom,dateTo,1);setDateFrom(a);setDateTo(b)}}>→</button></div></div>
  <div className="fb-actions">{canReport&&<div className="fb-export"><button className="excel-btn" onClick={exportProductsExcel} disabled={!filtered.length||exporting}>{exporting?"მზადდება...":"↓ პროდუქტების Excel"}</button><button className="excel-btn" onClick={exportExcel} disabled={!filtered.length||exporting}>{exporting?"მზადდება...":"↓ Excel"}</button></div>}<button className="light-btn" onClick={clearFilters}>გასუფთავება</button></div>
 </div>
 {loading?<div className="simple-empty">იტვირთება...</div>:!visible.length?<div className="simple-empty">შეკვეთები ვერ მოიძებნა.</div>:<div className="simple-table-wrap"><table className="simple-table fast-table"><thead><tr><th>№</th><th>მომხმარებელი</th><th>ტელეფონი</th><th>პროდუქტები</th><th>თრექინგი</th><th>თანამშრომელი</th><th>გადახდა / მიწოდება</th><th>ჯამი</th><th>სტატუსი</th><th title="გამზადებულია" style={{width:56,padding:"12px 4px",textAlign:"center"}}>მზადაა</th><th>თარიღი</th><th></th></tr></thead><tbody>{visible.map(o=><tr key={o.id}><td><b>#{o.order_number}</b>{(o as any).source==="nexo.ge"&&<span title={isExtraOrder((o as any).site_number)?"შეკვეთა extra.ge-დან":"შეკვეთა საიტიდან (nexo.ge)"} style={{marginLeft:6,padding:"1px 6px",borderRadius:6,background:"#51e400",color:"#004833",fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{isExtraOrder((o as any).site_number)?"EXTRA.GE":"NEXO.GE"}</span>}</td><td>{o.customer_name}</td><td><button className="copy-cell" title="კოპირება" onClick={()=>copy(o.customer_phone)}>{o.customer_phone}</button></td><td><div style={{display:"flex",flexWrap:"wrap",gap:6,minWidth:150,maxWidth:260}}>{(itemsByOrder[o.id]||[]).map((i,n)=><span key={n} title={`${i.product_name}${i.variant_name?` — ${i.variant_name}`:""} ×${i.quantity}`} style={{display:"inline-flex",alignItems:"center",gap:4,padding:"5px 8px",borderRadius:999,background:"#f2f4f7",border:"1px solid #e3e7ed",fontSize:12,fontWeight:600}}>{i.product_name}{i.variant_name?<small style={{fontWeight:500,opacity:.7}}> · {i.variant_name}</small>:null}<b>×{i.quantity}</b></span>)}{!(itemsByOrder[o.id]||[]).length&&<span style={{opacity:.5}}>—</span>}</div></td><td><input readOnly={!canEdit} className="tracking-inline" defaultValue={o.tracking_code||""} placeholder="თრექინგი" onBlur={e=>{const v=e.target.value.trim();if(v!==(o.tracking_code||""))quickSave(o,{tracking_code:v||null})}}/></td><td>{o.profiles?.full_name||"—"}</td><td><span style={{display:"inline-block",padding:"5px 8px",borderRadius:999,background:"#f2f4f7",border:"1px solid #e3e7ed",fontSize:12,fontWeight:700}}>{o.payment_type==="cod"?"კურიერთან":o.payment_type==="prepaid"?"წინასწარ":"—"}</span><div className="muted" style={{fontSize:12,marginTop:4}}>{deliveryLabel(o.delivery_method)}<br/>მიტანა: {(parseDeliveryFee(o.delivery_fee)??0).toFixed(2)} ₾</div></td><td><b>{Number(o.total).toFixed(2)} ₾</b></td><td><select className={`status-inline ${o.status}`} value={o.status} disabled={!canEdit||saving===o.id} onChange={e=>quickSave(o,{status:e.target.value as Status})}>{statuses.map(s=><option key={s} value={s}>{labels[s]}</option>)}</select></td><td style={{width:56,padding:"12px 4px",textAlign:"center"}}><label title={o.packed_at?`გამზადებულია · ${new Date(o.packed_at).toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})}`:"მონიშნე, როცა შეკვეთა შეფუთულია"} style={{display:"inline-flex",alignItems:"center",cursor:canPack?"pointer":"default"}}><input type="checkbox" checked={!!o.packed_at} disabled={!canPack||packing===o.id} onChange={e=>void setPacked(o,e.target.checked)} style={{width:18,height:18,margin:0}}/></label></td><td>{tbilisiOrderDate(o.created_at)}</td><td><div style={{display:"flex",gap:6,alignItems:"center",whiteSpace:"nowrap"}}>{canEdit&&(o.delivery_method==="onway"||o.delivery_method==="easy")&&<button type="button" className="light-btn" disabled={sendingOnway===o.id||!!o.tracking_code} onClick={()=>sendOnway(o)} title={o.tracking_code?`${o.delivery_method==="easy"?"Easy":"OnWay"}-ში უკვე გაგზავნილია · ${o.tracking_code}`:`${o.delivery_method==="easy"?"Easy":"OnWay"}-ში გაგზავნა`} style={{padding:"7px 9px",fontSize:12,opacity:o.tracking_code?.7:1,cursor:o.tracking_code?"not-allowed":"pointer"}}>{sendingOnway===o.id?"იგზავნება...":o.tracking_code?"✓ გაგზავნილია":(o.delivery_method==="easy"?"Easy":"OnWay")}</button>}<Link className="view-btn" href={`/orders/${o.id}`}>ნახვა</Link></div></td></tr>)}</tbody></table></div>}
 <div className="pager"><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}>← წინა</button><span>{page} / {pages}</span><button disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>შემდეგი →</button></div>
 </div></>
}
