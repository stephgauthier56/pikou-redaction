// Captures pour la notice : xvfb-run node docs/notice/shots.js docs/notice <photo.jpg> ; PDF : node docs/notice/pdf.js $PWD/docs/notice/notice.html notice.pdf
const path=require('path'),fs=require('fs'),os=require('os');
const {_electron:electron}=require('playwright');
const {createMockWp}=require('../../test/mock-wp.js');
const out=process.argv[2], img=process.argv[3];
(async()=>{
 const {server,store}=createMockWp({siteName:'Pikou Panez'}); 
 store.categories.splice(4); // quelques catégories réalistes
 store.categories.push({id:5,name:'Culture',parent:0},{id:6,name:'École et jeunesse',parent:0},{id:7,name:'Marchés et commerces',parent:2},{id:8,name:'Agenda',parent:0},{id:9,name:'Environnement',parent:0});
 await new Promise(r=>server.listen(0,r)); const site='http://localhost:'+server.address().port;
 const ud=fs.mkdtempSync(path.join(os.tmpdir(),'pk-'));
 const app=await electron.launch({executablePath:require('electron'),args:[path.join(__dirname,'../..'),'--user-data-dir='+ud,'--no-sandbox','--force-device-scale-factor=2']});
 const p=await app.firstWindow(); p.setDefaultTimeout(8000);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1180,800));
 await p.waitForTimeout(500);
 await p.fill('#f-user','marie'); 
 await p.screenshot({path:out+'/connexion.png'});
 await p.click('details.help summary'); await p.waitForTimeout(200);
 await p.locator('.login-card').screenshot({path:out+'/aide-mdp.png'});
 await p.click('details.help summary');
 await p.click('details.advanced summary'); await p.fill('#f-site',site); await p.fill('#f-user','autrice'); await p.fill('#f-pass','abcd efgh ijkl mnop qrst uvwx');
 await p.click('#login-btn'); await p.waitForSelector('#editor-screen:not([hidden])');
 await p.screenshot({path:out+'/vide.png'});
 await p.fill('#title','Le marché de Noël revient place de la Mairie');
 await p.click('#content');
 await p.keyboard.type('Le marché de Noël s’installe ');
 await p.keyboard.press('Control+b'); await p.keyboard.type('samedi 13 décembre'); await p.keyboard.press('Control+b');
 await p.keyboard.type(' sur la place de la Mairie, avec une trentaine d’');
 await p.keyboard.press('Control+i'); await p.keyboard.type('artisans locaux'); await p.keyboard.press('Control+i');
 await p.keyboard.type('.'); await p.keyboard.press('Enter');
 await p.keyboard.type('Le programme'); await p.selectOption('#block-type','h2'); await p.keyboard.press('End'); await p.keyboard.press('Enter'); await p.selectOption('#block-type','p');
 await p.keyboard.type('Vin chaud, chorale de l’école et visite du Père Noël à 16 h.');
 await p.setInputFiles('#image-input',img); await p.waitForSelector('#content figure[data-wp-id]');
 await p.click('#content figcaption'); await p.keyboard.type('Les chalets de l’an dernier');
 await p.fill('#content figure .alt-input','Chalets en bois illuminés sur la place');
 await p.click('#content figure .feature-img'); await p.waitForTimeout(300);
 await p.check('#cat-list label:has-text("Vie locale") input'); await p.check('#cat-list label:has-text("Agenda") input');
 await p.evaluate(()=>{document.querySelector('.writing').scrollTop=0; document.querySelector('.sidebar').scrollTop=0; document.getElementById('toast').hidden=true;});
 await p.waitForTimeout(300);
 await p.screenshot({path:out+'/redaction.png'});
 await p.locator('.toolbar').screenshot({path:out+'/barre.png'});
 await p.evaluate(()=>{document.querySelector('.sidebar').scrollTop=400;}); await p.waitForTimeout(200);
 await p.locator('.sidebar').screenshot({path:out+'/colonne.png'});
 await p.click('#save-btn'); await p.waitForSelector('#draft-status.ok');
 await p.evaluate(()=>{document.querySelector('.sidebar').scrollTop=0;}); await p.waitForTimeout(300);
 await p.locator('.sidebar .card:has(#save-btn)').screenshot({path:out+'/envoye.png'});
 const para=(h,id)=>'<!-- wp:paragraph'+(id?' {"metadata":{"noteId":['+id+']}}':'')+' -->\n<p>'+h+'</p>\n<!-- /wp:paragraph -->';
 store.posts.set(990,{id:990,author:7,status:'pending',title:'Assemblée générale du comité des fêtes',categories:[2],modified:'2026-12-02T18:20:00',content:[
  para('Le comité des fêtes tient son assemblée générale <mark class="wp-note" data-id="1">vendredi soir</mark>, à la salle polyvalente.',1),
  para('Au programme : le bilan de l’année, l’élection du bureau et le calendrier des animations.'),
  para('Un verre de l’amitié clôturera la soirée.',2)].join('\n\n')});
 const note=(id,parent,author_name,content)=>store.notes.push({id,post:990,parent,status:'hold',content,author_name,date:'2026-12-02T18:2'+id+':00'});
 note(1,0,'Stéphane','Préciser la date et l’heure.'); note(3,1,'Marie Autrice','C’est le 11 décembre à 20 h.'); note(2,0,'Stéphane','Ajouter un contact pour les nouveaux bénévoles ?');
 await p.click('#drafts-btn'); await p.waitForSelector('#drafts-list .draft-row'); await p.waitForTimeout(300);
 await p.locator('#drafts-dialog').screenshot({path:out+'/brouillons.png'});
 await p.click('#drafts-list .draft-row:has-text("Assemblée générale") button'); await p.waitForSelector('#notes-card:not([hidden])'); await p.waitForTimeout(500);
 await p.evaluate(()=>{document.getElementById('toast').hidden=true;document.querySelector('.sidebar').scrollTop=0;document.getElementById('notes-card').scrollIntoView({block:'nearest'});});
 await p.screenshot({path:out+'/notes.png'});
 await p.click('#drafts-btn'); await p.click('#drafts-list .draft-row:has-text("marché de Noël") button'); await p.waitForSelector('#content figure[data-wp-id]');
 // lien
 await p.evaluate(()=>{const w=document.createTreeWalker(document.getElementById('content'),NodeFilter.SHOW_TEXT);let t;while((t=w.nextNode())&&!t.nodeValue.includes('chorale'));const i=t.nodeValue.indexOf('chorale');const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+7);const s=getSelection();s.removeAllRanges();s.addRange(r);});
 await p.keyboard.press('Control+k'); await p.fill('#link-url','https://www.ecole-exemple.fr'); await p.waitForTimeout(200);
 await p.screenshot({path:out+'/lien.png'});
 await app.close(); server.close();
})().catch(e=>{console.error(e);process.exit(1)});
