import type { DocumentSource } from "../types.js";

// F110.23 — Norwegian (bokmål) translation of DPA_DA. Ids and order mirror the Danish master exactly; Danish prevails.
export const DPA_NB: DocumentSource = {
  doc: "dpa",
  locale: "nb",
  title: "Databehandleravtale",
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
        { id: "parter.p1", type: "p", text: "Behandlingsansvarlig: {customer.name}, org.nr. {customer.cvr}, {customer.address}." },
        { id: "parter.p2", type: "p", text: "Databehandler: {provider.name}, org.nr. {provider.cvr}, {provider.address}." },
        { id: "parter.p3", type: "p", text: "Avtalen er inngått {contract.date} og hører til avtalen «{contract.title}»." },
      ],
    },
    {
      id: "formaal",
      heading: "§ 1 Bakgrunn og formål",
      blocks: [
        { id: "formaal.p1", type: "p", text: "Databehandleren behandler personopplysninger på vegne av den behandlingsansvarlige for å levere de tjenestene partene har avtalt. Avtalen sikrer at behandlingen skjer i samsvar med personvernforordningen (GDPR) og gjeldende personvernlovgivning." },
      ],
    },
    {
      id: "instruks",
      heading: "§ 2 Behandling etter instruks",
      blocks: [
        { id: "instruks.p1", type: "p", text: "Databehandleren behandler personopplysninger bare etter dokumentert instruks fra den behandlingsansvarlige, med mindre noe annet følger av EU-retten eller dansk rett. Dersom en instruks etter databehandlerens oppfatning er i strid med regelverket, varsles den behandlingsansvarlige umiddelbart." },
      ],
    },
    {
      id: "fortrolighed",
      heading: "§ 3 Taushetsplikt",
      blocks: [
        { id: "fortrolighed.p1", type: "p", text: "Bare personer som trenger det for å levere tjenesten, får tilgang til personopplysningene, og de er underlagt taushetsplikt." },
      ],
    },
    {
      id: "sikkerhed",
      heading: "§ 4 Sikkerhet ved behandlingen",
      blocks: [
        { id: "sikkerhed.p1", type: "p", text: "Databehandleren treffer egnede tekniske og organisatoriske tiltak etter GDPR art. 32, herunder kryptering ved overføring og lagring, tilgangsstyring, logging av tilgang, sikkerhetskopier og en plan for sikkerhetshendelser." },
      ],
    },
    {
      id: "underdatabehandlere",
      heading: "§ 5 Underleverandører",
      blocks: [
        { id: "underdatabehandlere.p1", type: "p", text: "Den behandlingsansvarlige gir generell godkjenning til underleverandørene som er oppført nedenfor. Databehandleren varsler endringer minst 14 dager i forveien, og den behandlingsansvarlige kan protestere. Underleverandørene pålegges de samme forpliktelsene som i denne avtalen." },
        { id: "underdatabehandlere.facts", type: "facts", fact: "subprocessors" },
      ],
    },
    {
      id: "tredjelande",
      heading: "§ 6 Overføring til tredjeland",
      blocks: [
        { id: "tredjelande.p1", type: "p", text: "Overføring til land utenfor EU/EØS skjer bare med et gyldig overføringsgrunnlag etter GDPR kapittel V." },
      ],
    },
    {
      id: "bistand",
      heading: "§ 7 Bistand til den behandlingsansvarlige",
      blocks: [
        { id: "bistand.p1", type: "p", text: "Databehandleren bistår den behandlingsansvarlige med å oppfylle de registrertes rettigheter og med sikkerhet, konsekvensvurderinger og forhåndsdrøftinger, i den grad det er relevant for tjenesten." },
      ],
    },
    {
      id: "brud",
      heading: "§ 8 Brudd på personopplysningssikkerheten",
      blocks: [
        { id: "brud.p1", type: "p", text: "Databehandleren varsler den behandlingsansvarlige uten ugrunnet opphold og senest 24 timer etter å ha blitt kjent med et brudd, med de opplysningene den behandlingsansvarlige trenger for å melde det." },
      ],
    },
    {
      id: "produktanalyse",
      heading: "§ 9 Analyse for å forbedre databehandlerens produkter",
      blocks: [
        { id: "produktanalyse.p1", type: "p", text: "Databehandleren kan bruke opplysningene pseudonymisert til å analysere og forbedre sine produkter: bruk av produktene, strukturen i henvendelser og anonyme oversikter for grupper på minst 10 personer. Den pseudonymiserte analysekopien lagres i høyst 6 måneder. For dette formålet er databehandleren selvstendig behandlingsansvarlig." },
        { id: "produktanalyse.p2", type: "p", text: "Helseopplysninger og andre særlige kategorier inngår bare dersom den registrerte uttrykkelig har gitt samtykke." },
        { id: "produktanalyse.p3", type: "p", text: "Den behandlingsansvarlige kan når som helst protestere skriftlig mot denne analysen. Protesten gjelder fra den er mottatt. Unntak fra dette avtales bare i en egen kontrakt." },
        { id: "produktanalyse.p4", type: "p", text: "Den behandlingsansvarlige informerer sine egne brukere om analysen i sin personvernerklæring. Avsnittet nedenfor kan brukes uendret:" },
        { id: "produktanalyse.note", type: "note", text: "«Vår leverandør, {provider.name}, analyserer pseudonymiserte opplysninger om bruken av løsningen for å forbedre sine produkter. Navn og andre direkte kjennetegn fjernes eller erstattes først, helseopplysninger inngår bare med ditt uttrykkelige samtykke, og analysekopien lagres i høyst 6 måneder. Du kan protestere ved å kontakte oss.»" },
      ],
    },
    {
      id: "ophoer",
      heading: "§ 10 Sletting og tilbakelevering",
      blocks: [
        { id: "ophoer.p1", type: "p", text: "Når avtalen opphører, sletter eller tilbakeleverer databehandleren, etter den behandlingsansvarliges valg, alle personopplysninger, med mindre lovgivningen krever lagring. Sikkerhetskopier slettes innen 90 dager." },
      ],
    },
    {
      id: "revision",
      heading: "§ 11 Revisjon og inspeksjon",
      blocks: [
        { id: "revision.p1", type: "p", text: "Databehandleren gjør tilgjengelig de opplysningene som er nødvendige for å påvise at avtalen overholdes, og gir mulighet for revisjon etter rimelig varsel." },
      ],
    },
    {
      id: "varighed",
      heading: "§ 12 Ikrafttredelse, varighet og lovvalg",
      blocks: [
        { id: "varighed.p1", type: "p", text: "Avtalen gjelder så lenge databehandleren behandler personopplysninger for den behandlingsansvarlige. Avtalen er underlagt dansk rett, og tvister avgjøres ved de danske domstolene. Den danske utgaven gjelder ved avvik fra en oversettelse." },
      ],
    },
  ],
};
