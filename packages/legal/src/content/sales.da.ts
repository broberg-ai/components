import type { DocumentSource } from "../types.js";

/**
 * F110.25 — Handelsbetingelser for a webshop that sells to consumers in Denmark.
 * Grounded in forbrugeraftaleloven (fortrydelsesret, §§ 17–26, bilag 2: standardfortrydelsesformularen),
 * købeloven (reklamation, §§ 81–83) and Forbrugerombudsmandens rule that a card payment for goods is drawn
 * when the goods are sent. The EU ODR platform closed on 20 July 2025 and is deliberately not mentioned.
 * The shop's own payment methods, delivery and seller come from its facts (seller, salesPayment,
 * salesDelivery, returnAddress); the text never names a shop.
 * F110.27 — «moms, hvor der skal betales moms» is the owner's sentence, Decision Board 01a29cfa, 22 Dec 2026.
 * F110.26 — live without a lawyer on the owner's yes, Decision Board 01a298a8, 22 Dec 2026.
 */
export const SALES_DA: DocumentSource = {
  doc: "sales",
  locale: "da",
  title: "Handelsbetingelser",
  version: "2026-12-22.2",
  effectiveFrom: "2026-12-22",
  material: true,
  draft: false,
  sections: [
    {
      id: "saelger",
      heading: "Sælger",
      blocks: [
        { id: "saelger.p1", type: "facts", fact: "seller", text: "WEB HOUSE ApS, Riberhusvej 9, 9492 Blokhus, CVR 21221198. Kontakt: legal@broberg.ai." },
        { id: "saelger.p2", type: "p", text: "Betingelserne gælder, når du som forbruger køber varer eller ydelser i webshoppen." },
      ],
    },
    {
      id: "aftale",
      heading: "Aftalen",
      blocks: [
        { id: "aftale.p1", type: "p", text: "Aftalen er bindende, når du har modtaget vores ordrebekræftelse på mail. Ordrebekræftelsen viser, hvad du har købt, prisen og den version af betingelserne, der gælder for dit køb." },
        { id: "aftale.p2", type: "p", text: "Opdager du en fejl i ordrebekræftelsen, så skriv til os hurtigst muligt." },
      ],
    },
    {
      id: "priser",
      heading: "Priser",
      blocks: [
        { id: "priser.p1", type: "p", text: "Alle priser er i danske kroner og inklusive moms, hvor der skal betales moms. Fragt og eventuelle gebyrer vises, før du betaler, og du betaler aldrig mere end den samlede pris, du godkender." },
      ],
    },
    {
      id: "betaling",
      heading: "Betaling",
      blocks: [
        { id: "betaling.p1", type: "p", text: "Du kan betale med:" },
        { id: "betaling.list", type: "facts", fact: "salesPayment" },
        { id: "betaling.p2", type: "p", text: "Betaler du for varer med kort, reserveres beløbet, når du bestiller, og det trækkes først, når varen sendes eller er klar til afhentning. Gavekort og ydelser betales, når du køber dem." },
      ],
    },
    {
      id: "levering",
      heading: "Levering og afhentning",
      blocks: [
        { id: "levering.table", type: "facts", fact: "salesDelivery" },
        { id: "levering.p1", type: "p", text: "Varen er din risiko fra det øjeblik, du eller den, du har udpeget, har fået den. Er en vare forsinket eller beskadiget ved levering, så kontakt os." },
      ],
    },
    {
      id: "fortrydelse",
      heading: "Fortrydelsesret",
      blocks: [
        { id: "fortrydelse.p1", type: "p", text: "Du har 14 dages fortrydelsesret efter forbrugeraftaleloven. Fristen regnes for varer fra den dag, du modtager varen (ved flere varer på én ordre: den sidste vare), og for ydelser og gavekort fra den dag, aftalen indgås." },
        { id: "fortrydelse.p2", type: "p", text: "Vil du fortryde, skal du give os en utvetydig besked inden fristen, fx en mail. Du kan bruge standardfortrydelsesformularen nedenfor, men det er ikke et krav. Fristen er overholdt, hvis du sender beskeden, før den udløber." },
        { id: "fortrydelse.p3", type: "p", text: "Du skal sende varen tilbage senest 14 dage efter, at du har givet os besked, og du betaler selv returfragten. Varen skal sendes forsvarligt emballeret." },
        { id: "fortrydelse.retur", type: "facts", fact: "returnAddress", text: "Varen sendes retur til sælgerens adresse." },
        { id: "fortrydelse.p4", type: "p", text: "Vi tilbagebetaler det, du har betalt, inklusive den billigste standardlevering, senest 14 dage efter, at vi har fået din besked. Vi bruger samme betalingsmiddel, som du betalte med, medmindre du udtrykkeligt aftaler andet med os. Vi må vente med at betale tilbage, til vi har fået varen, eller du har vist, at den er sendt." },
        { id: "fortrydelse.p5", type: "p", text: "Du må undersøge varen, som du ville gøre i en butik. Har du brugt den mere end det, kan vi trække værdiforringelsen fra det beløb, du får tilbage." },
      ],
    },
    {
      id: "undtagelser",
      heading: "Når fortrydelsesretten ikke gælder",
      blocks: [
        {
          id: "undtagelser.list",
          type: "list",
          items: [
            "Forseglede varer, der af sundheds- eller hygiejnehensyn ikke kan returneres, fx hudpleje og kosmetik, når forseglingen er brudt efter leveringen.",
            "Ydelser, der er leveret fuldt ud, hvis du udtrykkeligt bad os om at begynde inden fristens udløb og accepterede, at fortrydelsesretten dermed bortfalder. Er en ydelse kun delvist leveret, betaler du for den del, der er leveret.",
          ],
        },
        { id: "undtagelser.p1", type: "p", text: "Et gavekort kan fortrydes inden for 14 dage, så længe det ikke er brugt." },
      ],
    },
    {
      id: "formular",
      heading: "Standardfortrydelsesformular",
      blocks: [
        { id: "formular.p1", type: "p", text: "Udfyld og returner kun denne formular, hvis du vil gøre fortrydelsesretten gældende. Send den til sælgeren øverst i betingelserne." },
        {
          id: "formular.list",
          type: "list",
          items: [
            "Jeg/vi (*) meddeler herved, at jeg/vi (*) ønsker at gøre fortrydelsesretten gældende i forbindelse med min/vores (*) købsaftale om følgende varer (*)/levering af følgende tjenesteydelser (*):",
            "Bestilt den (*)/modtaget den (*):",
            "Forbrugerens/forbrugernes navn:",
            "Forbrugerens/forbrugernes adresse:",
            "Forbrugerens/forbrugernes underskrift (kun hvis formularens indhold meddeles på papir):",
            "Dato:",
          ],
        },
        { id: "formular.note", type: "note", text: "(*) Det ikke-relevante udstreges." },
      ],
    },
    {
      id: "reklamation",
      heading: "Reklamation",
      blocks: [
        { id: "reklamation.p1", type: "p", text: "Du har 2 års reklamationsret efter købeloven. Det betyder, at du kan reklamere over fejl, der var der, da du fik varen. Fejl, der viser sig inden for det første år, formodes at have været der fra starten." },
        { id: "reklamation.p2", type: "p", text: "Du skal reklamere inden rimelig tid efter, at du har opdaget fejlen. Reklamerer du inden for 2 måneder, er det altid rettidigt." },
        { id: "reklamation.p3", type: "p", text: "Er reklamationen berettiget, dækker vi rimelige udgifter til at sende varen til os, og du kan efter købelovens regler få varen repareret eller ombyttet, få afslag i prisen eller hæve købet." },
      ],
    },
    {
      id: "klage",
      heading: "Klage",
      blocks: [
        { id: "klage.p1", type: "p", text: "Er du utilfreds, så skriv til os først — så finder vi en løsning." },
        { id: "klage.p2", type: "p", text: "Kan vi ikke blive enige, kan du klage til Center for Klageløsning i Nævnenes Hus, Toldboden 2, 8800 Viborg, via naevneneshus.dk. Du kan også gå til de almindelige domstole." },
      ],
    },
    {
      id: "persondata",
      heading: "Personoplysninger",
      blocks: [
        { id: "persondata.p1", type: "p", text: "Vi bruger dine oplysninger til at gennemføre og levere dit køb og til bogføring. Hvordan, hvor længe og dine rettigheder står i vores privatlivspolitik." },
      ],
    },
    {
      id: "aendringer",
      heading: "Ændringer",
      blocks: [
        { id: "aendringer.p1", type: "p", text: "Vi kan ændre betingelserne for fremtidige køb. Dit køb følger den version, der gjaldt, da du bestilte — den står i din ordrebekræftelse." },
      ],
    },
  ],
};
