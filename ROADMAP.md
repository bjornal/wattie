# Veikart

## 1. Trenertilkobling (ferdig)
Bluetooth FTMS, ERG-målwatt, puls, demotrener, fargeskjerm med testøkt.

## 2. Økter, bygger og FTP-test (ferdig)
Fri tur med valgt watt, fem ferdige økter, enkel intervallbygger, rampetest for FTP, oppsummering etter økta.

## PWA og GitHub Pages (ferdig)
Installerbar på nettbrettet, virker uten nett, publiseres automatisk ved push.

## 3. Neste småting
- Ramper i byggeren (en blokk som går fra én intensitet til en annen).
- Flere blokktyper i samme økt, for eksempel 3 × 8 min fulgt av 4 × 1 min.
- Pause automatisk når du slutter å tråkke.
- Redigere lagrede økter, ikke bare slette dem.

## 4. Historikk og form
- Liste over økter med tid, snitt- og normalisert watt, TSS.
- Form, tretthet og overskudd over tid (CTL, ATL, TSB), som treningsstatus hos Garmin.
- FTP-historikk.

## 5. Strava, og videre til Garmin og Apple Health
- Last opp hver økt til Strava (OAuth, FIT- eller TCX-fil). Strava sitt API er selvbetjent og krever ingen godkjenning for eget bruk.
- Strava sender økta videre til Garmin Connect, og Garmin sender den videre til Apple Health.
  Én opplasting gir dermed økta alle tre steder, uten egen iPhone-app.
- Reserve: eksporter FIT-fil som kan lastes opp manuelt til Garmin Connect.

## Senere
- Backend (Laravel) når økter og historikk skal deles mellom enheter.
- Spin-down for trenere på Wahoos egen styring (FTMS-trenere kan allerede kalibreres).
- Simuleringsmodus (stigning i stedet for fast watt) for fri tur.
