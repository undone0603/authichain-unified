import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {generateKeyPairSync,sign,verify,createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// Synthetic settlement fixture, NOT a real x402 settlement adapter.
const buyer=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519'),rail=generateKeyPairSync('ed25519');
const id=k=>createHash('sha256').update(k.export({type:'spki',format:'der'})).digest('hex');
const enc=x=>Buffer.from(JSON.stringify(x));
const sig=(x,k)=>sign(null,enc(x),k.privateKey);
const offer={sku:'GALACTIC-001',network:'eip155:8453',amount:'10000',recipient:'synthetic-merchant'};
const event={...offer,tx:'synthetic-tx-001',payer:id(buyer.publicKey),confirmed:true};
const proof=sig(event,rail), req={sku:offer.sku,tx:event.tx,payer:event.payer}, rs=sig(req,buyer);
const result=JSON.stringify({sku:offer.sku,receipt:'synthetic-provenance-receipt',tx:event.tx});
function open(file){
 const db=new DatabaseSync(file);
 db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS delivery(tx TEXT PRIMARY KEY,payer TEXT NOT NULL,sku TEXT NOT NULL,body TEXT NOT NULL)');
 return db;
}
function deliver(db,e,p,r,s,k){
 assert(verify(null,enc(e),rail.publicKey,p),'settlement signature');
 assert(verify(null,enc(r),k,s),'payer signature');
 assert(e.confirmed===true&&Object.keys(offer).every(x=>e[x]===offer[x]),'offer mismatch');
 assert(r.payer===id(k)&&r.payer===e.payer&&r.sku===e.sku&&r.tx===e.tx,'payer/resource binding');
 db.exec('BEGIN IMMEDIATE');
 try{
 const old=db.prepare('SELECT * FROM delivery WHERE tx=?').get(e.tx);
 if(old){assert(old.payer===r.payer&&old.sku===r.sku);db.exec('COMMIT');return old.body;}
 db.prepare('INSERT INTO delivery VALUES (?,?,?,?)').run(e.tx,r.payer,r.sku,result);
 db.exec('COMMIT');return result;
 }catch(err){db.exec('ROLLBACK');throw err;}
}
test('authenticated synthetic receipt, reopen, 20 retries, one durable delivery',()=>{
 const dir=mkdtempSync(join(tmpdir(),'galactic-')),file=join(dir,'receipt.db');
 try{
 let db=open(file);deliver(db,event,proof,req,rs,buyer.publicKey);db.close();
 db=open(file);const second=open(file);
 for(let i=0;i<20;i++)assert.equal(deliver(i%2?db:second,event,proof,req,rs,buyer.publicKey),result);
 const stolen={...req,payer:id(other.publicKey)};
 assert.throws(()=>deliver(db,event,proof,stolen,sig(stolen,other),other.publicKey));
 assert.throws(()=>deliver(db,{...event,amount:'1'},proof,req,rs,buyer.publicKey));
 for(const bad of [{...event,sku:'OTHER'},{...event,confirmed:false},{...event,amount:'1'}])
 assert.throws(()=>deliver(db,bad,sig(bad,rail),req,rs,buyer.publicKey));
 assert.throws(()=>deliver(db,event,proof,req,sig(req,other),buyer.publicKey));
 assert.equal(db.prepare('SELECT count(*) n FROM delivery').get().n,1);
 db.close();second.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
