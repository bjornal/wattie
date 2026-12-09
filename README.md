# Wattie

En enkel app for innendørssykling med smarttrener. Ren TypeScript, ingen rammeverk og ingen backend.
Ingen grafer under økta: hele skjermen får fargen til intensiteten du skal holde, fra grønt når det er lett
til rødt når det er hardt, med en stor nedtelling for blokka du er i.

## Hva den kan nå

- **Fri tur:** skriv inn ønsket watt, så holder treneren den. Juster 10 W om gangen med pluss og minus.
- **Fem ferdige økter:** Grunntrening 45 min, Tempo 2 × 15, Sweet spot 3 × 10, Terskel 4 × 6 og VO2 maks 5 × 3.
  Alle regnes ut fra FTP-en din, og kan gjøres 5 % lettere eller hardere underveis.
- **Intervallbygger:** antall drag, lengde og intensitet, hvile, oppvarming og nedtråkk. Lagres i nettleseren.
- **FTP-test (rampe):** 5 min oppvarming, deretter +6 % av FTP-en din hvert minutt til du ikke klarer mer.
  Ny FTP er 75 % av beste minutt. Testen stopper av seg selv når tråkkfrekvensen er under 40 i 5 sekunder,
  eller når du trykker «Klarer ikke mer». Du velger selv om resultatet skal brukes som ny FTP.
- Hele skjermen har fargen til intensiteten, med stor nedtelling. De siste 10 sekundene stiger fargen til neste blokk
  opp fra bunnen, og det piper på 3, 2, 1.
- Oppsummering etter økta: tid, snittwatt, snittpuls og kJ.
- Etter økta eller testen senkes treneren til 40 % av FTP, så du ikke blir stående på siste mål.
- Bluetooth: smarttrener (FTMS med ERG, Wahoos egen ERG, eller bare effektmåler) og pulsbelte. Demotrener for å prøve uten sykkel.
- **Kalibrering (spin-down)** fra appen for trenere med FTMS: tråkk opp over fartsmålet, slutt når den sier fra, og la hjulet trille ut.
  Trenere på Wahoos egen styring kalibreres i Wahoo-appen (koble fra Wattie først).
- Holder skjermen våken. Fullskjerm-knapp.

Alt lagres bare i nettleseren på enheten du bruker: FTP, egne økter og forrige økt. Ingenting sendes noe sted.

Tastatur på PC: mellomrom starter og pauser, pil opp og ned endrer intensiteten med 5 %, pil høyre hopper over blokka.

## Kjør den

Du trenger Node 22.18 eller nyere.

```sh
npm ci            # installerer nøyaktig de låste versjonene
npm run dev       # utviklingsserver på http://localhost:5173
```

Åpne adressen i Chrome eller Edge og trykk **Connect trainer**.

Andre kommandoer:

```sh
npm test          # tester for Bluetooth-tolkingen og øktlogikken
npm run typecheck # TypeScript-sjekk
npm run build     # ferdig app i dist/
npm run preview   # serverer dist/ på port 4173
```

## Publiser som app på GitHub Pages

Appen er en PWA: den kan installeres på nettbrettet med eget ikon, åpnes i fullskjerm og virker uten nett.
GitHub bygger og publiserer den automatisk hver gang du pusher til `main`
(se `.github/workflows/pages.yml`: den kjører testene, bygger og publiserer).

**Første gang:**

1. Lag et nytt, tomt repo på GitHub, for eksempel `wattie`. Det må være offentlig, med mindre du har GitHub Pro.
   Koden blir da synlig, men FTP, økter og treningsdata ligger bare i nettleseren på nettbrettet.
2. I repoet på GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. I prosjektmappa:
   ```sh
   git init -b main
   git add .
   git commit -m "Wattie: første versjon"
   git remote add origin https://github.com/BRUKERNAVN/wattie.git
   git push -u origin main
   ```
4. Under **Actions** i repoet ser du jobben. Etter et minutt eller to er den grønn, og appen ligger på
   `https://BRUKERNAVN.github.io/wattie/`.
   Hvis den første kjøringen feilet fordi Pages ikke var slått på ennå: åpne jobben og trykk **Re-run all jobs**.

**På Android-nettbrettet:**

1. Åpne adressen i Chrome.
2. Trykk **Installer som app** øverst på sida, eller ⋮-menyen → **Installer app**.
3. Åpne Wattie fra hjemskjermen. Første gang spør Chrome om lov til å bruke Bluetooth når du kobler til treneren.

**Oppdateringer:** push til `main`. Neste gang appen åpnes med nett, hentes den nye versjonen.
Noen ganger må den åpnes to ganger før den nye versjonen vises.

**Viktig:** FTP, egne økter og forrige økt lagres i Chrome på nettbrettet, knyttet til adressen.
Hold deg til én adresse. Avinstallerer du appen eller sletter nettleserdataene, forsvinner de.

## Teste på nettbrettet uten å publisere

Web Bluetooth virker bare på sikre sider: `https://…` eller `http://localhost`. Vil du teste fra PC-en
over hjemmenettet før du publiserer:

1. Kjør `npm run dev` på PC-en.
2. På nettbrettet, åpne `chrome://flags/#unsafely-treat-insecure-origin-as-secure`.
3. Skriv inn PC-ens adresse, for eksempel `http://192.168.1.50:5173`, og sett flagget til Enabled.
4. Start Chrome på nytt og åpne adressen.

Installering og frakoblet modus virker bare i den publiserte versjonen (`npm run build`), ikke med `npm run dev`.

iPad og iPhone fungerer ikke: alle nettlesere på iOS bruker Safari-motoren, som ikke har Web Bluetooth.

## Tips for hjulbasert trener

- Pump dekket til samme trykk før hver økt.
- Varm opp 10 minutter, og kjør spin-down-kalibrering i produsentens app nå og da.
- ERG-endringer kjennes tregere enn på en direct-drive-trener. Det er treneren, ikke appen.

Står det "power only" etter tilkobling, tilbyr ikke treneren FTMS-styring over Bluetooth.
Loggen nederst på oppsettsida viser hva treneren svarte.

## Avhengigheter

Ingen i den ferdige appen. Bare tre utviklingsverktøy, låst til nøyaktige versjoner:
`typescript` 7.0.2, `vite` 8.3.8 og `@types/web-bluetooth` 0.0.22 (bare typedefinisjoner), 18 pakker totalt.
`.npmrc` slår av installasjonsskript og lagrer nøyaktige versjoner. Kjør `npm audit` etter oppdateringer.

Barlow-fontene lastes fra fonts.bunny.net, en fontvert som ikke sporer brukere. Fjern de to linjene
i `index.html` for å bruke systemfontene i stedet.

## Hvor ting er

| Fil | Hva den gjør |
| --- | --- |
| `src/ftms.ts` | Tolker og lager Bluetooth-meldingene. Ingen nettleserkode, så den testes i Node |
| `src/devices.ts` | Bluetooth-tilkobling til trener og pulsbelte, og demotreneren |
| `src/session.ts` | Ferdige økter, intervallbyggeren, rampetesten, farger og wattsoner |
| `src/stats.ts` | Snitt, beste minutt og kJ |
| `src/main.ts` | Oppsett- og øktskjermen, opptak av økta |
| `src/style.css` | All styling |
| `index.html` | Markup for begge skjermene |
| `public/sw.js` | Service worker: frakoblet modus og installering |
| `public/manifest.webmanifest` | Appnavn, ikoner og fullskjerm |
| `.github/workflows/pages.yml` | Tester, bygger og publiserer til GitHub Pages |
| `tests/` | Tester, kjøres med `npm test` |

Se [ROADMAP.md](ROADMAP.md) for hva som kommer.
