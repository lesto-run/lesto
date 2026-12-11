// The site Worker: it serves the site and is its own control plane. Both text modules ride inside every version:
// content.txt is this version's site content, self-modules.txt is a copy of this Worker's own built code.
import { createCmsWorker } from "@lesto/cms";

import contentText from "./content.txt";
import selfModulesText from "./self-modules.txt";

export default createCmsWorker({ contentText, selfModulesText });
