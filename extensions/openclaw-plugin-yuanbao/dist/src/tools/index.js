import { registerGroupTools } from './group.js';
import { registerMemberTools } from './member.js';
export function registerTools(api) {
    registerMemberTools(api);
    registerGroupTools(api);
}
//# sourceMappingURL=index.js.map