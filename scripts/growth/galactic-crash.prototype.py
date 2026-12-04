# Isolated storage/side-effect model; no real facilitator or production DB.
import sqlite3, tempfile, os, multiprocessing as mp, pathlib
def db(path):
 c=sqlite3.connect(path,timeout=20)
 c.execute('PRAGMA synchronous=FULL')
 return c
def attempt(path,phase):
 c=db(path)
 with c:
  won=c.execute("INSERT OR IGNORE INTO claims VALUES ('nonce',NULL)").rowcount
 if not won:return
 if phase=='claim':os._exit(71)
 # Separate durable synthetic rail represents the external effect.
 with c:c.execute("INSERT INTO rail VALUES ('nonce')")
 if phase=='rail':os._exit(72)
 with c:c.execute("UPDATE claims SET body='receipt' WHERE k='nonce'")
 if phase=='result':os._exit(73)
def run(phase):
 with tempfile.TemporaryDirectory() as d:
  p=str(pathlib.Path(d)/'db')
  with db(p) as c:
   c.executescript('CREATE TABLE claims(k TEXT PRIMARY KEY,body TEXT);CREATE TABLE rail(k TEXT PRIMARY KEY);')
  if phase:
   x=mp.Process(target=attempt,args=(p,phase));x.start();x.join(10)
   assert x.exitcode=={'claim':71,'rail':72,'result':73}[phase]
  workers=[mp.Process(target=attempt,args=(p,None)) for _ in range(24)]
  for x in workers:x.start()
  for x in workers:x.join(15);assert x.exitcode==0
  with db(p) as c:
   n,body=c.execute('SELECT count(*),max(body) FROM claims').fetchone()
   rail=c.execute('SELECT count(*) FROM rail').fetchone()[0]
  assert n==1
  assert (rail,body)==({None:(1,'receipt'),'claim':(0,None),'rail':(1,None),'result':(1,'receipt')}[phase])
  print('PHASE',phase,'24_PROCESSES','claims',n,'rail_effects',rail,'body',body,flush=True)
if __name__=='__main__':
 for phase in (None,'claim','rail','result'):run(phase)
