import type { DocumentSource } from "../types.js";
import { TERMS_DA } from "./terms.da.js";
import { PRIVACY_DA } from "./privacy.da.js";
import { TRUST_DA } from "./trust.da.js";
import { DPA_DA } from "./dpa.da.js";
import { SUPPORT_DA } from "./support.da.js";
import { MODULES_DA } from "./modules.da.js";
import { SALES_DA } from "./sales.da.js";
import { TERMS_EN } from "./terms.en.js";
import { PRIVACY_EN } from "./privacy.en.js";
import { TRUST_EN } from "./trust.en.js";
import { DPA_EN } from "./dpa.en.js";
import { SUPPORT_EN } from "./support.en.js";
import { MODULES_EN } from "./modules.en.js";
import { SALES_EN } from "./sales.en.js";
import { DPA_NB } from "./dpa.nb.js";
import { DPA_SV } from "./dpa.sv.js";

/** Every authored document. Danish is the master and prevails; English (F110.4) mirrors it block for block; the DPA also in Norwegian and Swedish (F110.23). */
export const SOURCES: DocumentSource[] = [
  TERMS_DA, PRIVACY_DA, TRUST_DA, DPA_DA, SUPPORT_DA, MODULES_DA, SALES_DA,
  TERMS_EN, PRIVACY_EN, TRUST_EN, DPA_EN, SUPPORT_EN, MODULES_EN, SALES_EN,
  DPA_NB, DPA_SV,
];

