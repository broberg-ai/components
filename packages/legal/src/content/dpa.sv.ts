import type { DocumentSource } from "../types.js";

// F110.23 — Swedish translation of DPA_DA. Ids and order mirror the Danish master exactly; Danish prevails.
export const DPA_SV: DocumentSource = {
  doc: "dpa",
  locale: "sv",
  title: "Personuppgiftsbiträdesavtal",
  version: "2026-11-02",
  effectiveFrom: "2026-11-02",
  material: true,
  draft: false,
  translationOf: { version: "2026-11-02", sourceHash: "f010df51a1606121d196f2eb7db5937763bf7d75417ce2cc4c7da48769a1b66c" },
  sections: [
    {
      id: "parter",
      heading: "Parter",
      blocks: [
        { id: "parter.p1", type: "p", text: "Personuppgiftsansvarig: {customer.name}, org.nr {customer.cvr}, {customer.address}." },
        { id: "parter.p2", type: "p", text: "Personuppgiftsbiträde: {provider.name}, org.nr {provider.cvr}, {provider.address}." },
        { id: "parter.p3", type: "p", text: "Avtalet ingicks den {contract.date} och hör till avtalet «{contract.title}»." },
      ],
    },
    {
      id: "formaal",
      heading: "§ 1 Bakgrund och syfte",
      blocks: [
        { id: "formaal.p1", type: "p", text: "Personuppgiftsbiträdet behandlar personuppgifter för den personuppgiftsansvariges räkning för att leverera de tjänster som parterna har avtalat. Avtalet säkerställer att behandlingen sker i enlighet med dataskyddsförordningen (GDPR) och tillämplig dataskyddslagstiftning." },
      ],
    },
    {
      id: "instruks",
      heading: "§ 2 Behandling enligt instruktion",
      blocks: [
        { id: "instruks.p1", type: "p", text: "Personuppgiftsbiträdet behandlar personuppgifter endast enligt dokumenterade instruktioner från den personuppgiftsansvarige, om inte annat följer av unionsrätten eller dansk rätt. Om en instruktion enligt personuppgiftsbiträdets uppfattning strider mot reglerna underrättas den personuppgiftsansvarige omedelbart." },
      ],
    },
    {
      id: "fortrolighed",
      heading: "§ 3 Sekretess",
      blocks: [
        { id: "fortrolighed.p1", type: "p", text: "Endast personer som behöver det för att leverera tjänsten får tillgång till personuppgifterna, och de omfattas av tystnadsplikt." },
      ],
    },
    {
      id: "sikkerhed",
      heading: "§ 4 Säkerhet i behandlingen",
      blocks: [
        { id: "sikkerhed.p1", type: "p", text: "Personuppgiftsbiträdet vidtar lämpliga tekniska och organisatoriska åtgärder enligt artikel 32 i GDPR, bland annat kryptering vid överföring och lagring, behörighetsstyrning, loggning av åtkomst, säkerhetskopior och en plan för säkerhetsincidenter." },
      ],
    },
    {
      id: "underdatabehandlere",
      heading: "§ 5 Underbiträden",
      blocks: [
        { id: "underdatabehandlere.p1", type: "p", text: "Den personuppgiftsansvarige ger ett allmänt godkännande av de underbiträden som anges nedan. Personuppgiftsbiträdet aviserar ändringar minst 14 dagar i förväg, och den personuppgiftsansvarige kan invända. Underbiträdena åläggs samma skyldigheter som i detta avtal." },
        { id: "underdatabehandlere.facts", type: "facts", fact: "subprocessors" },
      ],
    },
    {
      id: "tredjelande",
      heading: "§ 6 Överföring till tredjeland",
      blocks: [
        { id: "tredjelande.p1", type: "p", text: "Överföring till länder utanför EU/EES sker endast med en giltig överföringsgrund enligt kapitel V i GDPR." },
      ],
    },
    {
      id: "bistand",
      heading: "§ 7 Bistånd till den personuppgiftsansvarige",
      blocks: [
        { id: "bistand.p1", type: "p", text: "Personuppgiftsbiträdet bistår den personuppgiftsansvarige med att tillgodose de registrerades rättigheter samt med säkerhet, konsekvensbedömningar och förhandssamråd, i den mån det är relevant för tjänsten." },
      ],
    },
    {
      id: "brud",
      heading: "§ 8 Personuppgiftsincidenter",
      blocks: [
        { id: "brud.p1", type: "p", text: "Personuppgiftsbiträdet underrättar den personuppgiftsansvarige utan onödigt dröjsmål och senast 24 timmar efter att ha fått kännedom om en incident, med de uppgifter som den personuppgiftsansvarige behöver för att anmäla den." },
      ],
    },
    {
      id: "produktanalyse",
      heading: "§ 9 Analys för att förbättra personuppgiftsbiträdets produkter",
      blocks: [
        { id: "produktanalyse.p1", type: "p", text: "Personuppgiftsbiträdet får använda uppgifterna pseudonymiserade för att analysera och förbättra sina produkter: användningen av produkterna, strukturen i ärenden och anonyma sammanställningar för grupper om minst 10 personer. Den pseudonymiserade analyskopian sparas i högst 6 månader. För detta ändamål är personuppgiftsbiträdet självständigt personuppgiftsansvarigt." },
        { id: "produktanalyse.p2", type: "p", text: "Uppgifter om hälsa och andra särskilda kategorier ingår endast om den registrerade uttryckligen har gett sitt samtycke." },
        { id: "produktanalyse.p3", type: "p", text: "Den personuppgiftsansvarige kan när som helst skriftligen invända mot denna analys. Invändningen gäller från det att den har tagits emot. Undantag från detta avtalas endast i ett separat avtal." },
        { id: "produktanalyse.p4", type: "p", text: "Den personuppgiftsansvarige informerar sina egna användare om analysen i sin integritetspolicy. Stycket nedan kan användas oförändrat:" },
        { id: "produktanalyse.note", type: "note", text: "«Vår leverantör, {provider.name}, analyserar pseudonymiserade uppgifter om användningen av lösningen för att förbättra sina produkter. Namn och andra direkta kännetecken tas först bort eller ersätts, uppgifter om hälsa ingår endast med ditt uttryckliga samtycke, och analyskopian sparas i högst 6 månader. Du kan invända genom att kontakta oss.»" },
      ],
    },
    {
      id: "ophoer",
      heading: "§ 10 Radering och återlämnande",
      blocks: [
        { id: "ophoer.p1", type: "p", text: "När avtalet upphör raderar eller återlämnar personuppgiftsbiträdet, enligt den personuppgiftsansvariges val, alla personuppgifter, om inte lagstiftningen kräver att de sparas. Säkerhetskopior raderas inom 90 dagar." },
      ],
    },
    {
      id: "revision",
      heading: "§ 11 Granskning och inspektion",
      blocks: [
        { id: "revision.p1", type: "p", text: "Personuppgiftsbiträdet tillhandahåller den information som krävs för att visa att avtalet följs och möjliggör granskning efter rimligt varsel." },
      ],
    },
    {
      id: "varighed",
      heading: "§ 12 Ikraftträdande, giltighetstid och tillämplig lag",
      blocks: [
        { id: "varighed.p1", type: "p", text: "Avtalet gäller så länge personuppgiftsbiträdet behandlar personuppgifter för den personuppgiftsansvariges räkning. Avtalet ska tolkas enligt dansk rätt, och tvister avgörs av danska domstolar. Den danska versionen gäller vid avvikelse från en översättning." },
      ],
    },
  ],
};
