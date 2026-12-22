import type { DocumentSource } from "../types.js";

// F110.25 — translation of SALES_DA. Ids and order mirror the Danish master exactly; Danish prevails.
// The withdrawal form is the official English wording of the EU model form (Directive 2011/83/EU, Annex I(B)).
export const SALES_EN: DocumentSource = {
  doc: "sales",
  locale: "en",
  title: "Terms of sale",
  version: "2026-12-22.2",
  effectiveFrom: "2026-12-22",
  material: true,
  draft: false,
  translationOf: { version: "2026-12-22.2", sourceHash: "f586f442dae02d5b7e3d3308df3a7ae8b8b0132d52c4b2591d9bb8dd47b64c7c" },
  sections: [
    {
      id: "saelger",
      heading: "Seller",
      blocks: [
        { id: "saelger.p1", type: "facts", fact: "seller", text: "WEB HOUSE ApS, Riberhusvej 9, 9492 Blokhus, Denmark, CVR 21221198. Contact: legal@broberg.ai." },
        { id: "saelger.p2", type: "p", text: "These terms apply when you, as a consumer, buy goods or services in the webshop." },
      ],
    },
    {
      id: "aftale",
      heading: "The agreement",
      blocks: [
        { id: "aftale.p1", type: "p", text: "The agreement is binding once you have received our order confirmation by email. The confirmation shows what you bought, the price and the version of these terms that applies to your purchase." },
        { id: "aftale.p2", type: "p", text: "If you find a mistake in the order confirmation, write to us as soon as possible." },
      ],
    },
    {
      id: "priser",
      heading: "Prices",
      blocks: [
        { id: "priser.p1", type: "p", text: "All prices are in Danish kroner and include VAT where VAT is due. Shipping and any fees are shown before you pay, and you never pay more than the total you approve." },
      ],
    },
    {
      id: "betaling",
      heading: "Payment",
      blocks: [
        { id: "betaling.p1", type: "p", text: "You can pay with:" },
        { id: "betaling.list", type: "facts", fact: "salesPayment" },
        { id: "betaling.p2", type: "p", text: "If you pay for goods by card, the amount is reserved when you order and drawn only when the goods are sent or ready for pick-up. Gift cards and services are paid when you buy them." },
      ],
    },
    {
      id: "levering",
      heading: "Delivery and pick-up",
      blocks: [
        { id: "levering.table", type: "facts", fact: "salesDelivery" },
        { id: "levering.p1", type: "p", text: "The goods are at your risk from the moment you, or someone you have named, receive them. If an item is late or damaged on delivery, contact us." },
      ],
    },
    {
      id: "fortrydelse",
      heading: "Right of withdrawal",
      blocks: [
        { id: "fortrydelse.p1", type: "p", text: "You have a 14-day right of withdrawal under the Danish Consumer Contracts Act. For goods the period runs from the day you receive them (for several items on one order: the last item); for services and gift cards from the day the agreement is made." },
        { id: "fortrydelse.p2", type: "p", text: "To withdraw, send us a clear statement before the period ends, for example an email. You may use the model withdrawal form below, but you do not have to. You are in time if you send it before the period ends." },
        { id: "fortrydelse.p3", type: "p", text: "Send the goods back no later than 14 days after telling us, at your own cost. Pack them so they are not damaged in transit." },
        { id: "fortrydelse.retur", type: "facts", fact: "returnAddress", text: "Return the goods to the seller's address." },
        { id: "fortrydelse.p4", type: "p", text: "We refund what you paid, including the cheapest standard delivery, no later than 14 days after receiving your statement, using the same means of payment unless you expressly agree otherwise with us. We may wait with the refund until we have the goods back or you have shown that they were sent." },
        { id: "fortrydelse.p5", type: "p", text: "You may examine the goods as you would in a shop. If you have handled them more than that, we may deduct the loss in value from the refund." },
      ],
    },
    {
      id: "undtagelser",
      heading: "When the right of withdrawal does not apply",
      blocks: [
        {
          id: "undtagelser.list",
          type: "list",
          items: [
            "Sealed goods that cannot be returned for health or hygiene reasons, such as skincare and cosmetics, once unsealed after delivery.",
            "Services fully performed, if you expressly asked us to start before the period ended and accepted that the right of withdrawal would then be lost. If a service is only partly performed, you pay for the part performed.",
          ],
        },
        { id: "undtagelser.p1", type: "p", text: "A gift card can be withdrawn within 14 days as long as it has not been used." },
      ],
    },
    {
      id: "formular",
      heading: "Model withdrawal form",
      blocks: [
        { id: "formular.p1", type: "p", text: "Complete and return this form only if you wish to withdraw from the contract. Send it to the seller named at the top of these terms." },
        {
          id: "formular.list",
          type: "list",
          items: [
            "I/We (*) hereby give notice that I/We (*) withdraw from my/our (*) contract of sale of the following goods (*)/for the provision of the following service (*):",
            "Ordered on (*)/received on (*):",
            "Name of consumer(s):",
            "Address of consumer(s):",
            "Signature of consumer(s) (only if this form is notified on paper):",
            "Date:",
          ],
        },
        { id: "formular.note", type: "note", text: "(*) Delete as appropriate." },
      ],
    },
    {
      id: "reklamation",
      heading: "Complaints about defects",
      blocks: [
        { id: "reklamation.p1", type: "p", text: "You have a 2-year right to complain about defects under the Danish Sale of Goods Act: about faults that existed when you received the goods. A fault that appears within the first year is presumed to have existed from the start." },
        { id: "reklamation.p2", type: "p", text: "You must complain within a reasonable time after discovering the fault. A complaint within 2 months is always in time." },
        { id: "reklamation.p3", type: "p", text: "If the complaint is justified, we cover reasonable costs of sending the goods to us, and under the Act you can have them repaired or replaced, get a price reduction or cancel the purchase." },
      ],
    },
    {
      id: "klage",
      heading: "Disputes",
      blocks: [
        { id: "klage.p1", type: "p", text: "If you are not satisfied, write to us first — we will find a solution." },
        { id: "klage.p2", type: "p", text: "If we cannot agree, you can complain to the Centre for Complaint Resolution at the Danish Appeals Boards, Toldboden 2, 8800 Viborg, Denmark, via naevneneshus.dk. You can also go to the ordinary courts." },
      ],
    },
    {
      id: "persondata",
      heading: "Personal data",
      blocks: [
        { id: "persondata.p1", type: "p", text: "We use your information to carry out and deliver your purchase and for bookkeeping. How, for how long and your rights are set out in our privacy policy." },
      ],
    },
    {
      id: "aendringer",
      heading: "Changes",
      blocks: [
        { id: "aendringer.p1", type: "p", text: "We may change these terms for future purchases. Your purchase follows the version in force when you ordered — it is in your order confirmation." },
      ],
    },
  ],
};
