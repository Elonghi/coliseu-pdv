"use client";
/* Product images are authenticated route assets; bypassing next/image avoids unauthenticated optimizer fetches. */
/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Minus, Plus, Search, ShoppingCart, Trash2, X } from "lucide-react";
import { CompletePlayerForm } from "@/components/comandas/complete-player-form";
import { InstallAppButton } from "@/components/pwa";
import { ComandaItemsCard, ComandaViewDialog, ScanNotice, type ReadNotice } from "@/components/pos-scan";
import { ReceiptPrinter, type PrinterOption } from "@/components/receipt-printer";
import { useBarcodeScanner, type ReadSource } from "@/components/use-barcode-scanner";
import { DiscountField } from "@/components/pos-discount";
import { discountPayload, itemDiscountCents, type ItemDiscount } from "@/lib/discount";
import { formatMoney } from "@/lib/money";
import { cashReceivedCents } from "@/lib/payment";
import { comandaItemKey, looksLikeBarcode, mergeComandaItems, type LaunchResult, type ScanComanda, type ScanComandaItem, type ScanProduct, type ScanResult } from "@/lib/scan";

type Product=ScanProduct;
/** Desconto do item: em % (discountBasisPoints) ou, quando há discountCents, em dinheiro no total do item. */
type CartItem=Product&{quantity:number;discountBasisPoints:number;discountCents?:number};
type Method={code:string;name:string};
type Player={id:string;name:string;email:string|null;phone:string|null;creditBalanceCents:number};
/** Cobrança de uma comanda: o carrinho é a conta dela (só leitura) e o jogador já está escolhido. */
type ComandaCart={sessionId:string;number:number;totalCents:number;player:Player&{provisional:boolean};items:CartItem[]};
/** Comanda que está recebendo os produtos lidos: depois de bipar o cartão, cada produto bipado entra na conta dela, não na venda.
 * Cada lançamento troca o objeto: é isso que reinicia o cronômetro de inatividade. */
type Active={comanda:ScanComanda&{session:NonNullable<ScanComanda["session"]>};items:ScanComandaItem[];last:string|null};
/** Sem leitura por este tempo, o PDV volta a lançar na venda (evita jogar o produto do cliente seguinte na conta do anterior). */
const COMANDA_IDLE_MS=90_000;
const moneyInput=(value:string)=>Math.round((Number(value.replace(",","."))||0)*100);
const localDate=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
async function getJson<T>(url:string):Promise<T>{
  const response=await fetch(url,{cache:"no-store"}).catch(()=>null);
  if(!response)throw new Error("Sem conexão com o servidor. Leia o código de novo.");
  const body=await response.json().catch(()=>null);
  if(!response.ok||body===null)throw new Error(body?.error??"Não foi possível consultar o código. Leia de novo.");
  return body as T;
}

/** Cobrar a comanda: carga completa de propósito, o PDV guarda a comanda do momento em que a tela abriu. */
// eslint-disable-next-line @next/next/no-location-assign-relative-destination
const goCharge=(sessionId:string)=>window.location.assign(`/pdv?comanda=${sessionId}`);
async function postJson<T>(url:string,body:unknown):Promise<T>{
  const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),cache:"no-store"}).catch(()=>null);
  if(!response)throw new Error("Sem conexão com o servidor. Confira a conta da comanda antes de ler o produto de novo.");
  const data=await response.json().catch(()=>null);
  if(!response.ok||data===null)throw Object.assign(new Error(data?.error??"Não foi possível lançar na comanda."),{code:data?.code as string|undefined});
  return data as T;
}

export function PosClient({methods,userName,isAdmin,comanda:initialComanda,comandaUnavailable,printers=[],storeId=null}:{methods:Method[];userName:string;isAdmin:boolean;comanda?:ComandaCart;comandaUnavailable?:boolean;printers?:PrinterOption[];storeId?:string|null}){
  // A comanda é a do momento em que a tela abriu. Depois da venda ela fica encerrada no servidor e uma atualização da página não traz mais o carrinho; o estado guardado mantém a tela de sucesso.
  const [comanda]=useState(initialComanda);
  const [query,setQuery]=useState("");
  const [results,setResults]=useState<Product[]>([]);
  const [resultsFor,setResultsFor]=useState("");
  const [notice,setNotice]=useState<ReadNotice|null>(null);
  const [viewing,setViewing]=useState<ScanComanda|null>(null);
  const [active,setActive]=useState<Active|null>(null);
  const [cart,setCart]=useState<CartItem[]>(comanda?.items??[]);
  const [loading,setLoading]=useState(false);
  const [checkout,setCheckoutState]=useState(false);
  const [error,setError]=useState("");
  const [success,setSuccess]=useState<{id:number;number:string;totalCents:number;complete?:{id:string;name:string;phone:string|null;email:string|null}}|null>(null);
  const [paymentValues,setPaymentValues]=useState<Record<string,string>>({});
  const [cashReceived,setCashReceived]=useState("");
  const [playerQuery,setPlayerQuery]=useState("");
  const [playerResults,setPlayerResults]=useState<Player[]>([]);
  const [selectedPlayer,setSelectedPlayer]=useState<Player|null>(null);
  const [futureDueDate,setFutureDueDate]=useState(localDate());
  const [ready,setReady]=useState(false);
  const inputRef=useRef<HTMLInputElement>(null);
  const hydrated=useRef(false);
  const cartRef=useRef(cart);
  const checkoutRef=useRef(checkout);
  const activeRef=useRef<Active|null>(null);
  const reads=useRef<Promise<void>>(Promise.resolve());

  useEffect(()=>{queueMicrotask(()=>{if(comanda){setReady(true);return}try{const value=localStorage.getItem("coliseu-cart");if(value)setCart(JSON.parse(value))}catch{}finally{hydrated.current=true;setReady(true)}})},[comanda]);
  useEffect(()=>{if(hydrated.current)localStorage.setItem("coliseu-cart",JSON.stringify(cart))},[cart]);
  useEffect(()=>{let active=true;const timer=setTimeout(async()=>{const term=query.trim();if(!term){setResults([]);return}const response=await fetch(`/api/pos/products?q=${encodeURIComponent(term)}`);if(!response.ok)return;const found=await response.json();if(active){setResults(found);setResultsFor(term)}},250);return()=>{active=false;clearTimeout(timer)}},[query]);
  useEffect(()=>{cartRef.current=cart},[cart]);
  useEffect(()=>{checkoutRef.current=checkout},[checkout]);
  useEffect(()=>{if(!active)return;const timer=setTimeout(()=>{activeRef.current=null;setActive(null);setNotice({tone:"warn",text:`A comanda ${active.comanda.number} saiu do modo de lançamento por inatividade. Os próximos produtos entram na venda.`})},COMANDA_IDLE_MS);return()=>clearTimeout(timer)},[active]);
  // Esc encerra o modo comanda, a não ser que haja uma janela aberta (o Esc então só a fecha). Pergunta ao DOM: a janela já fechada pode demorar
  // alguns instantes para sair do estado do React, e o ouvinte é um só, sem depender de re-registro.
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(event.key!=="Escape"||!activeRef.current||checkoutRef.current||document.querySelector("dialog[open]"))return;activeRef.current=null;setActive(null);setNotice(null)};window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key)},[]);
  useEffect(()=>{if(notice?.tone!=="ok")return;const timer=setTimeout(()=>setNotice(null),6000);return()=>clearTimeout(timer)},[notice]);
  useEffect(()=>{let active=true;const timer=setTimeout(async()=>{if(playerQuery.trim().length<2){setPlayerResults([]);return}const response=await fetch(`/api/pos/players?q=${encodeURIComponent(playerQuery)}`);if(response.ok&&active)setPlayerResults(await response.json())},250);return()=>{active=false;clearTimeout(timer)}},[playerQuery]);

  const put=useCallback((product:Product)=>setCart(old=>{const found=old.find(i=>i.id===product.id);if(found){if(found.quantity>=product.stockQuantity)return old;return old.map(i=>i.id===product.id?{...i,quantity:i.quantity+1}:i)}return[...old,{...product,quantity:1,discountBasisPoints:0}]}),[]);
  // Escolha na lista: limpa a busca. A leitura da pistola usa só `put`, para não apagar o próximo código que já está chegando.
  function pick(product:Product){
    setQuery("");setResults([]);inputRef.current?.focus();
    if(activeRef.current){reads.current=reads.current.then(()=>addRead(product));return}
    put(product);setNotice(null);
  }
  const subtotal=useMemo(()=>cart.reduce((sum,item)=>sum+item.salePriceCents*item.quantity,0),[cart]);
  const discount=useMemo(()=>cart.reduce((sum,item)=>sum+itemDiscountCents(item.salePriceCents*item.quantity,item),0),[cart]);
  const total=subtotal-discount;
  // No modo comanda a lista e o resumo mostram a conta dela; a venda em andamento fica guardada até sair do modo.
  const launching=active&&!comanda?active:null;
  const cartUnits=cart.reduce((sum,item)=>sum+item.quantity,0);
  const needsPlayer=moneyInput(paymentValues.PLAYER_CREDIT??"")>0||moneyInput(paymentValues.FUTURE??"")>0;
  const usesFuture=moneyInput(paymentValues.FUTURE??"")>0;

  const openCheckout=useCallback(()=>{if(!cart.length||!methods.length)return;const preferred=methods.find(m=>m.code==="PIX")??methods[0];setError("");setPaymentValues({[preferred.code]:(total/100).toFixed(2)});setSelectedPlayer(comanda?comanda.player:null);setPlayerQuery(comanda?comanda.player.name:"");setFutureDueDate(localDate());setCheckoutState(true)},[cart.length,methods,total,comanda]);
  function setCheckout(value:boolean){if(value)openCheckout();else setCheckoutState(false)}
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(event.key==="F2"){event.preventDefault();inputRef.current?.focus()}if(event.key==="F4"){event.preventDefault();const target=activeRef.current;if(target){if(target.items.length)goCharge(target.comanda.session.id);return}openCheckout()}};window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key)},[openCheckout]);
  function quantity(id:string,delta:number){setCart(old=>old.map(item=>item.id===id?{...item,quantity:Math.max(1,Math.min(item.stockQuantity,item.quantity+delta))}:item))}
  function changeDiscount(id:string,next:ItemDiscount){setCart(old=>old.map(item=>item.id===id?{...item,discountBasisPoints:next.discountBasisPoints,discountCents:next.discountCents}:item))}

  const say=(tone:ReadNotice["tone"],text:string)=>setNotice({tone,text});

  /** Produto lido com a comanda ativa: entra na conta dela (o servidor confere preço e estoque). */
  async function launch(product:Product,target:Active){
    try{
      const result=await postJson<LaunchResult>("/api/pos/comanda-item",{sessionId:target.comanda.session.id,productId:product.id});
      if(result.comanda.session){const next={comanda:{...result.comanda,session:result.comanda.session},items:mergeComandaItems(target.items,result.comanda.session.items),last:comandaItemKey(result.added)};activeRef.current=next;setActive(next)}
      else{activeRef.current=null;setActive(null)}
      say("ok",`${result.added.name} lançado na comanda ${target.comanda.number} (${result.added.quantity} no total).`);
    }catch(cause){
      if((cause as {code?:string}).code==="SESSION_CLOSED"){activeRef.current=null;setActive(null)}
      say("error",cause instanceof Error?cause.message:"Não foi possível lançar na comanda.");
    }
  }

  async function addRead(product:Product){
    if(checkoutRef.current){setError("Leitura ignorada: feche o pagamento para lançar itens.");return}
    setViewing(null);
    const target=activeRef.current;
    if(target){await launch(product,target);return}
    const inCart=cartRef.current.find(item=>item.id===product.id)?.quantity??0;
    if(inCart>=product.stockQuantity){say("error",`${product.name}: só há ${product.stockQuantity} em estoque e a venda já tem ${inCart}.`);return}
    put(product);
    // A próxima leitura pode ser processada antes de o React redesenhar: a contagem já fica atualizada.
    cartRef.current=inCart?cartRef.current.map(item=>item.id===product.id?{...item,quantity:inCart+1}:item):[...cartRef.current,{...product,quantity:1,discountBasisPoints:0}];
    say("ok",`${product.name} lançado na venda (${inCart+1} no total).`);
  }

  async function handleRead(code:string,shown:Product[],source:ReadSource){
    try{
      const result=await getJson<ScanResult>(`/api/pos/scan?code=${encodeURIComponent(code)}`);
      if(result.type==="comanda"){
        if(result.comanda.session){
          // No caixa normal, os produtos lidos em seguida entram nesta comanda. Na tela que cobra uma comanda só se mostra a conta.
          if(!comanda){
            // No caixa normal a conta já aparece na lista de itens: não abre janela. "Ver conta" no aviso abre os detalhes, se precisar.
            const session=result.comanda.session;
            const next={comanda:{...result.comanda,session},items:session.items,last:null};activeRef.current=next;setActive(next);setViewing(null);
            const units=session.items.reduce((sum,item)=>sum+item.quantity,0);
            say("ok",`Comanda ${result.comanda.number} (${session.playerName}): ${units} ${units===1?"item":"itens"}, ${formatMoney(session.totalCents)}. Leia os produtos para lançar na conta dela.`);
          }else{setViewing(result.comanda);setNotice(null)}
        }
        else{setViewing(null);say("warn",result.comanda.active?`A comanda ${result.comanda.number} está livre: não há conta aberta.`:`A comanda ${result.comanda.number} está desativada.`)}
        return;
      }
      if(result.type==="problem"){setViewing(null);say("error",result.message);return}
      if(comanda){setViewing(null);say("warn",`Esta tela cobra só a conta da comanda ${comanda.number}. Para vender outro item, volte ao caixa.`);return}
      if(result.type==="product"){await addRead(result.product);return}
      // Não é um código exato: Enter numa busca por nome escolhe o primeiro da lista, como sempre.
      if(shown[0]){await addRead(shown[0]);return}
      if(source==="search"&&!looksLikeBarcode(code)){
        // Enter antes de a lista aparecer: mostra os resultados para a pessoa escolher.
        const found=await getJson<Product[]>(`/api/pos/products?q=${encodeURIComponent(code)}`);
        if(found.length){
          const input=inputRef.current;
          if(input&&!input.value){setQuery(code);setResults(found);setResultsFor(code);requestAnimationFrame(()=>{if(input.value===code)input.select()})}
          return;
        }
        say("error",`Nenhum produto encontrado para “${code}”.`);return;
      }
      say("error",result.message);
    }catch(cause){say("error",cause instanceof Error?cause.message:"Não foi possível consultar o código. Leia de novo.")}
  }

  function readCode(raw:string,source:ReadSource){
    const code=raw.trim();
    // A lista só vale como escolha se já é a do texto do campo: a pistola dá Enter antes de a busca voltar.
    const shown=source==="search"&&resultsFor===code?results:[];
    if(source==="search"){setQuery("");setResults([])}
    if(!code||!ready)return;
    if(checkout){setError("Leitura ignorada: feche o pagamento para ler outro código.");return}
    // Leitura na tela de "Venda concluída": já é a próxima venda.
    if(success&&!comanda)setSuccess(null);
    setNotice(null);
    reads.current=reads.current.then(()=>handleRead(code,shown,source));
  }
  useBarcodeScanner(inputRef,readCode);

  async function finish(){
    setError("");setNotice(null);
    if(needsPlayer&&!selectedPlayer){setError("Selecione o jogador para crédito ou pagamento futuro.");return}
    if(usesFuture&&!futureDueDate){setError("Informe o vencimento do pagamento futuro.");return}
    const payments=methods.map(method=>{const special=["PLAYER_CREDIT","FUTURE"].includes(method.code);return {methodCode:method.code,amountAppliedCents:moneyInput(paymentValues[method.code]??""),amountReceivedCents:method.code==="CASH"&&paymentValues[method.code]?cashReceivedCents(moneyInput(paymentValues[method.code]??""),cashReceived.trim()?moneyInput(cashReceived):null):undefined,playerId:special?selectedPlayer?.id:undefined,dueDate:method.code==="FUTURE"?futureDueDate:undefined}}).filter(payment=>payment.amountAppliedCents>0);
    if(payments.reduce((sum,payment)=>sum+payment.amountAppliedCents,0)!==total){setError("A soma dos pagamentos deve ser igual ao total.");return}
    setLoading(true);
    try{const response=await fetch("/api/sales",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({items:cart.map(item=>({productId:item.id,quantity:item.quantity,...discountPayload(item.salePriceCents*item.quantity,item.maxDiscountBps,item)})),payments,comandaSessionId:comanda?.sessionId})});const body=await response.json();if(!response.ok)throw new Error(body.error);setSuccess({id:body.id,number:body.number,totalCents:body.totalCents,complete:comanda?.player.provisional?{id:comanda.player.id,name:comanda.player.name,phone:comanda.player.phone,email:comanda.player.email}:undefined});setCart([]);setPaymentValues({});setCashReceived("");setSelectedPlayer(null);setCheckout(false)}catch(cause){setError(cause instanceof Error?cause.message:"Falha ao finalizar venda.")}finally{setLoading(false)}
  }

  return <div className="min-h-screen bg-slate-100"><header className="pos-header px-5 py-3 flex justify-between items-center"><div><b className="text-emerald-400 tracking-[.18em] text-xs">COLISEON</b><h1 className="font-black text-xl">Frente de caixa</h1></div><div className="flex items-center gap-2"><span className="hidden sm:inline text-sm text-slate-300">{userName}</span><InstallAppButton className="btn bg-white/10 text-white text-sm"/><Link href="/minhas-vendas" className="btn bg-white/10 text-white text-sm">Minhas vendas</Link>{isAdmin&&<Link href="/admin" className="btn bg-white/10 text-white text-sm">Painel</Link>}</div></header>{comandaUnavailable&&!comanda&&<div className="px-5 py-3 bg-amber-50 border-b flex flex-wrap items-center gap-3"><b>Esta comanda já foi encerrada ou não existe.</b><Link href="/admin/comandas" className="ml-auto btn btn-ghost text-sm">Voltar às comandas</Link></div>}{active&&!comanda&&<div data-testid="comanda-mode" className="px-5 py-3 bg-sky-50 border-b border-sky-200 flex flex-wrap items-center gap-x-4 gap-y-2"><b>Lançando na comanda {active.comanda.number}</b><span className="text-slate-700">{active.comanda.session.playerName} · {formatMoney(active.comanda.session.totalCents)} na conta</span><span className="text-sm text-sky-900">Os produtos lidos agora entram na conta desta comanda, não na venda.</span><div className="ml-auto flex gap-2"><button type="button" className="btn btn-ghost text-sm" onClick={()=>setViewing(active.comanda)}>Ver conta</button><button type="button" className="btn btn-primary text-sm" onClick={()=>{activeRef.current=null;setActive(null);inputRef.current?.focus()}}>Sair da comanda <small>Esc</small></button></div></div>}{comanda&&<div className="px-5 py-3 bg-emerald-50 border-b flex flex-wrap items-center gap-3"><b>Cobrando a comanda {comanda.number}</b><span className="text-slate-600">{comanda.player.name}</span><Link href="/admin/comandas" className="ml-auto btn btn-ghost text-sm">Voltar às comandas</Link></div>}
    <main className="p-4 grid lg:grid-cols-[1.45fr_.75fr] gap-4 max-w-[1600px] mx-auto"><section className="grid gap-4 content-start">{!comanda&&<div className="card p-4 relative"><label className="label"><span className="flex gap-2 items-center"><Search size={17}/> Buscar produto <small className="ml-auto text-gray-400">F2</small></span><input ref={inputRef} className="field text-lg" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Nome, SKU ou código de barras" autoComplete="off" autoFocus disabled={!ready}/><span className="field-hint">{launching?`Os produtos lidos entram na conta da comanda ${launching.comanda.number}. Esc para voltar à venda.`:"Com a pistola, o produto entra direto na venda. Leia o cartão da comanda e, em seguida, os produtos para lançá-los na conta dela."}</span></label>{results.length>0&&<div className="absolute z-10 bg-white border rounded-xl shadow-xl left-4 right-4 mt-2 max-h-96 overflow-auto">{results.map(product=><button key={product.id} onClick={()=>pick(product)} className="w-full p-3 flex text-left items-center gap-3 border-b hover:bg-slate-50"><div className="w-12 h-12 rounded-lg bg-slate-100 overflow-hidden">{product.imageKey&&<img src={`/api/uploads/${product.imageKey}`} alt="" className="w-full h-full object-cover"/>}</div><span className="flex-1"><b className="block">{product.name}</b><small className="text-gray-500">{product.sku} · Estoque {product.stockQuantity}</small></span><b>{formatMoney(product.salePriceCents)}</b></button>)}</div>}</div>}
      <ScanNotice notice={notice} onDismiss={()=>setNotice(null)}/>
      {launching?<ComandaItemsCard number={launching.comanda.number} playerName={launching.comanda.session.playerName} items={launching.items} last={launching.last}/>:<div className="card"><div className="p-4 flex items-center gap-2"><ShoppingCart size={19}/><h2 className="font-black">Itens da venda</h2><span className="badge badge-ok ml-auto">{cartUnits} itens</span></div>{cart.length===0?<div className="text-center p-14 text-gray-400"><ShoppingCart className="mx-auto mb-3" size={42}/><p>Leia o código de um produto ou busque para começar.</p></div>:<div className="grid">{cart.map(item=>{const line=item.salePriceCents*item.quantity-itemDiscountCents(item.salePriceCents*item.quantity,item);return <article key={item.id} className="p-4 border-t grid sm:grid-cols-[1fr_auto_auto_auto] gap-3 items-center"><div><b>{item.name}</b><p className="text-sm text-gray-500">{item.sku} · {formatMoney(item.salePriceCents)} / {item.unitCode}</p></div><div className="flex items-center">{!comanda&&<button className="btn btn-ghost p-2" onClick={()=>quantity(item.id,-1)}><Minus size={15}/></button>}<b className="w-10 text-center">{item.quantity}</b>{!comanda&&<button className="btn btn-ghost p-2" onClick={()=>quantity(item.id,1)}><Plus size={15}/></button>}</div><DiscountField name={item.name} grossCents={item.salePriceCents*item.quantity} maxDiscountBps={item.maxDiscountBps} value={item} onChange={next=>changeDiscount(item.id,next)}/><div className="flex items-center gap-3 justify-end"><b className="min-w-24 text-right">{formatMoney(line)}</b>{!comanda&&<button className="text-red-600" onClick={()=>setCart(old=>old.filter(value=>value.id!==item.id))}><Trash2 size={18}/></button>}</div></article>})}</div>}</div>}</section>
      {launching?<aside className="card p-5 h-fit lg:sticky lg:top-4"><p className="text-sm text-gray-500 font-bold">COMANDA {launching.comanda.number}</p><div className="grid gap-3 py-5 border-b"><div className="flex justify-between"><span>Itens</span><b>{launching.items.reduce((sum,item)=>sum+item.quantity,0)}</b></div><div className="flex justify-between"><span>Cliente</span><b>{launching.comanda.session.playerName}</b></div></div><div className="flex justify-between items-end py-6"><span className="font-bold">TOTAL</span><strong className="text-4xl">{formatMoney(launching.comanda.session.totalCents)}</strong></div><button type="button" className="btn btn-success w-full text-lg py-4" disabled={!launching.items.length} onClick={()=>goCharge(launching.comanda.session.id)}>Cobrar comanda <small>F4</small></button>{cart.length>0&&<p className="field-hint mt-3">A venda em andamento ({cartUnits} itens) fica guardada. Saia da comanda (Esc) para voltar a ela.</p>}</aside>:<aside className="card p-5 h-fit lg:sticky lg:top-4"><p className="text-sm text-gray-500 font-bold">RESUMO</p><div className="grid gap-3 py-5 border-b"><div className="flex justify-between"><span>Subtotal</span><b>{formatMoney(subtotal)}</b></div><div className="flex justify-between text-emerald-700"><span>Descontos</span><b>- {formatMoney(discount)}</b></div></div><div className="flex justify-between items-end py-6"><span className="font-bold">TOTAL</span><strong className="text-4xl">{formatMoney(total)}</strong></div><button className="btn btn-success w-full text-lg py-4" disabled={!cart.length} onClick={()=>setCheckout(true)}>Finalizar venda <small>F4</small></button>{!comanda&&<button className="btn btn-ghost w-full mt-2" disabled={!cart.length} onClick={()=>confirm("Limpar o carrinho?")&&setCart([])}>Limpar</button>}</aside>}</main>
    {checkout&&<div data-overlay className="fixed inset-0 bg-black/50 z-20 grid place-items-center p-4"><section className="card w-full max-w-2xl max-h-[90vh] overflow-auto p-6 grid gap-5"><header className="flex justify-between"><div><p className="text-sm text-gray-500 font-bold">CONFIRMAÇÃO</p><h2 className="text-2xl font-black">Pagamento</h2></div><button onClick={()=>setCheckout(false)}><X/></button></header><div className="bg-slate-100 rounded-xl p-4 flex justify-between"><span>Total da venda</span><b className="text-2xl">{formatMoney(total)}</b></div>
      <div className="grid sm:grid-cols-2 gap-3">{methods.map(method=><label className="label" key={method.code}>{method.name}<input className="field" inputMode="decimal" placeholder="0,00" value={paymentValues[method.code]??""} onChange={event=>setPaymentValues(value=>({...value,[method.code]:event.target.value}))}/>{method.code==="CASH"&&paymentValues.CASH&&<><span>Valor recebido</span><input className="field" inputMode="decimal" value={cashReceived} onChange={event=>setCashReceived(event.target.value)} placeholder="0,00"/></>}{method.code==="FUTURE"&&usesFuture&&<><span>Vencimento</span><input className="field" type="date" value={futureDueDate} onChange={event=>setFutureDueDate(event.target.value)}/></>}</label>)}</div>
      {needsPlayer&&<div className="border rounded-xl p-4 grid gap-3 relative"><label className="label">Buscar jogador<input className="field" value={playerQuery} onChange={event=>{setPlayerQuery(event.target.value);setSelectedPlayer(null)}} placeholder="Nome, e-mail ou telefone"/></label>{playerResults.length>0&&!selectedPlayer&&<div className="absolute z-10 top-20 left-4 right-4 bg-white border shadow-xl rounded-xl overflow-hidden">{playerResults.map(player=><button key={player.id} className="w-full text-left p-3 border-b hover:bg-slate-50 flex justify-between" onClick={()=>{setSelectedPlayer(player);setPlayerQuery(player.name);setPlayerResults([])}}><span><b className="block">{player.name}</b><small>{player.email||player.phone||"Sem contato"}</small></span><b className={player.creditBalanceCents<0?"text-red-600":"text-emerald-700"}>{formatMoney(player.creditBalanceCents)}</b></button>)}</div>}{selectedPlayer&&<div className="bg-emerald-50 rounded-lg p-3 flex justify-between"><span><b className="block">{selectedPlayer.name}</b><small>Saldo disponível (pode ficar negativo)</small></span><strong className={selectedPlayer.creditBalanceCents<0?"text-red-600":"text-emerald-700"}>{formatMoney(selectedPlayer.creditBalanceCents)}</strong></div>}</div>}
      <p className="text-sm text-gray-500">Distribua o total entre uma ou mais formas. Crédito e pagamento futuro exigem um jogador e ficam registrados no extrato.</p>{error&&<p className="notice-error">{error}</p>}<button className="btn btn-success py-3" disabled={loading} onClick={finish}>{loading?"Finalizando...":"Confirmar venda"}</button></section></div>}
    {viewing?.session&&<ComandaViewDialog comanda={{...viewing,session:viewing.session}} chargingSessionId={comanda?.sessionId} onClose={()=>{setViewing(null);inputRef.current?.focus()}}/>}
    {success&&<div data-overlay className="fixed inset-0 bg-black/50 z-30 grid place-items-center p-4 overflow-y-auto"><section className="card max-w-md w-full p-8 text-center max-h-[92vh] overflow-y-auto"><div className="w-16 h-16 bg-emerald-100 text-emerald-700 rounded-full grid place-items-center text-3xl mx-auto">✓</div><h2 className="text-2xl font-black mt-4">Venda concluída</h2><p className="text-gray-500 mt-1">{success.number}</p><strong className="text-3xl block my-5">{formatMoney(success.totalCents)}</strong>{storeId&&<ReceiptPrinter key={success.id} saleId={success.id} printers={printers} storeId={storeId}/>}{success.complete&&<div className="text-left border rounded-xl p-4 mb-4 grid gap-3"><div><b>Complete o cadastro de {success.complete.name}</b><p className="text-sm text-gray-500">O cliente ficou com cadastro provisório (só o nome). Registre os dados dele agora.</p></div><CompletePlayerForm playerId={success.complete.id} sessionId={comanda?.sessionId} name={success.complete.name} phone={success.complete.phone} email={success.complete.email}/></div>}{comanda?<Link className="btn btn-primary w-full" href="/admin/comandas">Voltar às comandas</Link>:<button className="btn btn-primary w-full" onClick={()=>{setSuccess(null);inputRef.current?.focus()}}>Nova venda</button>}</section></div>}
  </div>;
}
