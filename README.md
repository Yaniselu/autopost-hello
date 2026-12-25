# Velosyntech Auto-Poster

Postează singur, fără să-ți ții calculatorul pornit, pe **Instagram și pe pagina de Facebook**:
- **12 stiluri video în rotație** (fiecare postare are alt stil): pixel art, chalkboard, glow sketch, PS2, comic,
  flat vector, minimal line, CGI motion, LEGO-style, explainer 3D + Cinematic 3D și Liquid Glass. Mai întâi se postează
  câte unul din fiecare, apoi mai des stilurile care merg (vizualizări, timp de vizionare, salvări, distribuiri).
- **Efecte de randare 3D în fiecare video**: materiale PBR cu clearcoat, normal maps, iluminare din mediu (IBL), umbre de contact, reflexii planare (podele lucioase, asfalt ud la ploaie), conuri de lumină volumetrică, particule pe GPU (praf în lumină), ferestre cu interior mapping (camere cu adâncime, aprinse noaptea), bloom HDR pe lumini/ecrane și motion blur.
- **Oameni cu proporții reale** (cap, ochi cu iris și pleoape, nas, buze, urechi, coate și genunchi articulați, haine cu textură de țesătură, piele cu sheen) și **sol fotorealist**: asfalt, pavele, iarbă (plus fire de iarbă 3D mișcate de vânt pe GPU), nisip, parchet, gresie, marmură, piatră cubică, zăpadă, cauciuc de sală – texturi PBR generate procedural (`tools/gen_textures.py`, fără licențe externe). Stilul lego păstrează minifigurinele.
- **Fiecare video în alt loc și altă situație**: plajă, terasă pe acoperiș noaptea, bucătărie de restaurant, supermarket,
  aeroport, în mașină, cabană la zăpadă, sală de sport, piață, stație spațială, „în interiorul telefonului”, plus strada cu
  magazin/casă/birou/depozit/parc. Vreme (ploaie, zăpadă, frunze), unghiuri de cameră diferite, 17 tipuri de povești
  (vacanță, road trip, haos în bucătărie, zbor întârziat, sezonul sărbătorilor, călătorie în timp etc.). Locurile folosite
  recent nu se repetă.
- **Maxim 2 postări pe zi** (13:00 și 19:00): o zi 2 reels, o zi 1 reel + 1 carusel. Reels scurte (15–25 s), hook mare pe ecran
  în prima secundă, limbaj simplu, 2 din 3 postări sunt valoare pură, finalul invită la comentariul „DEMO” (lead-uri).
- **Trei stiluri în mix** (vechi) (setarea „Mix”): din 5 reels pe zi, 3 sunt **povești animate** (personaje 3D cartoon într-un orășel:
  afacerea are o problemă care crește, Velosyntech o rezolvă, final fericit; un cuvânt pe ecran sincronizat cu vocea, bară de
  iconițe care se umple, notificări, chat AI live pe telefon, card de final cu Follow și buclă perfectă la început),
  iar celelalte alternează Cinematic 3D (iPhone + Mac) și Liquid Glass.
- **Temă deschisă** (fundal alb murdar) pentru reels, carusele și stories, cu mult motion design.
- **Fiecare reel arată altfel**: un „regizor” automat alege la fiecare video alte unghiuri de cameră (14 variante), alt fundal
  (bokeh, grilă tech, spot de lumină), alt stil de text (cinetic, subtitrări tip CapCut, mașină de scris), alte tranziții
  (whip, zoom, glitch, flash), alte culori, altă muzică și alte finisaje de iPhone/Mac. Nu repetă combinația videoclipului anterior.
- **Reels cinematice 3D**: mockup-uri tip MacBook (notch, difuzoare, Space Black/Silver) și iPhone Pro (titan natural/negru/alb/deșert/albastru, 3 camere), animate, structura HOOK → PROBLEMA → SOLUȚIA (3 pași) → REZULTATUL → CTA, cu text Liquid Glass, muzică cinematică și efecte sonore
- **Carusel** (1 pe zi în mod implicit): copertă 3D, 5 slide-uri cu idei, slide final cu Follow
- **Stories** (sfat, întrebare, fapt), cu imagini 3D
- **Folosește contul real**: înainte de fiecare postare citește profilul (logo, urmăritori, ultimele postări) și analizează
  reel-urile/caruselurile existente (texte, like-uri, comentarii, imagini) ca să scrie în stilul care merge la voi.
  Logo-ul apare în video, iar la final telefonul arată profilul real cu grid-ul real și un tap pe „Follow” → „Following ✓”.
- **Voce AI în engleză** (voci neurale gratuite, alternate) cu subtitrări sincronizate cuvânt cu cuvânt; muzica scade sub voce.
- **Învață din rezultate**: vizualizări, salvări, distribuiri, like-uri, comentarii pentru fiecare postare → alege mai des
  temele, tipurile de hook și stilul care merg; recomandă orele; raport în panou („Ce funcționează”).
- **Test A/B de hook-uri**: 3 variante (întrebare, cifră, afirmație…) la fiecare reel; alege tipul care performează.
- **Comentariu „DEMO” → DM automat** cu link-ul (Instagram + Facebook) + răspuns public „Just sent you a DM 📩”.
- **Răspunsuri automate la comentarii**, pe Instagram și Facebook
- Textele le scrie Google Gemini (gratuit). Modelul se alege automat, iar răspunsurile la comentarii folosesc modelul mai ieftin.

**Panoul** (cu parolă): https://autopost-hello.vercel.app

```
Panou (Vercel)  ──▶  GitHub Actions (face conținutul + postează)  ──▶  Instagram + Facebook
                         └── imaginile trec prin Vercel Blob (link public temporar, șters după postare)
```

## Configurare (în panou)
1. **Instalează / actualizează** programarea, cu un singur buton.
2. **Cheia Gemini** (gratuită): https://aistudio.google.com/apikey
3. **Conectează Instagram + Facebook**:
   - contul de Instagram trebuie să fie **Business/Creator** și legat de **pagina de Facebook**;
   - din aplicația Meta (developers.facebook.com → aplicația ta → App settings → Basic) copiezi **App ID** și **App Secret**;
   - în **Graph API Explorer** alegi aplicația ta sus-dreapta, adaugi permisiunile afișate în panou și apeși
     **Generate Access Token**;
   - în fereastra Facebook apasă **Editează accesul** și **bifează pagina și contul de Instagram**;
   - lipește token-ul (începe cu `EAA…`). Panoul spune exact ce lipsește dacă ceva nu e în regulă.
4. **Previzualizare**: alegi tipul (Reel, Carusel, Story) și apeși. Rezultatul apare direct în Istoric, în ~5–8 minute.

## Bine de știut
- **Minute GitHub**: un Reel cinematic durează ~6–10 minute de rulare. Repo-urile **private** au 2000 de minute
  gratuite pe lună, adică aproximativ 3–4 reels pe zi plus carusel, stories și comentarii.
  Pentru 8 reels pe zi, fă repo-ul **public** (Settings → General → Change visibility): minutele devin nelimitate,
  iar cheile rămân secrete în GitHub Secrets.
- **Modelele 3D** (laptop + telefon) sunt construite din cod, în stilul MacBook/iPhone, dar fără logo Apple.
  Așa nu ai probleme de licență sau de marcă înregistrată pe un cont de business.
- Muzica e compusă automat, fără copyright. Poți pune melodiile tale în `assets/music/`.
- Dacă o postare pe Facebook eșuează, cea de pe Instagram rămâne. Eroarea apare separat în Istoric.

## Structura
```
autoposter/   Python: texte (llm.py, content.py), reel cinematic (cinematic.py), carusel/stories (stills.py),
              publicare IG+FB (publish.py), comentarii (comments.py), programare (due.py)
renderer/     scena 3D (three.js în Chromium headless)
panel/        panoul web cu parolă (Vercel)
settings.json setările (le modifică panoul)
data/         istoric postări, comentarii la care s-a răspuns
```

## Stilul „Filmat real”

Reel-uri montate din clipuri filmate cu adevărat (Pixabay), nu din grafică 3D. Fiecare replică se scrie pentru o scenă anume (clientul scrie pe telefon, așteaptă,
proprietarul e ocupat, clientul citește răspunsul și zâmbește…), iar programul caută clipuri care arată exact asta (`SCENES` în `autoposter/footage.py`).
Un model AI alege clipurile, apoi verifică din nou cadrele reale și le respinge pe cele care nu se potrivesc cu textul, au alte mărci sau copii.
Grafica de brand (titlu, subtitrări pe fraze, carduri de sticlă mată, final cu logo) e în `autoposter/film_overlay.py`.

1. Fă cont pe Pixabay, ia cheia gratuită de pe https://pixabay.com/api/docs/ și salveaz-o în panou, la „Cheia Pixabay”. (Merge și o cheie Pexels existentă.)
2. Alege în panou stilul „🎥 Filmat real”. Fără cheie, sau dacă un clip nu se găsește la o postare programată, se postează un reel 3D.

Oamenii din clipuri sunt ilustrativi: nu îi prezenta drept clienți Velosyntech.
