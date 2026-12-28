// Something the creator or their agent can act on: its message is written for them. `field` names the listing detail
// to fix, when there is one. `exit` is the command's exit code: 1 refused or failed, 2 wrong usage, 3 no working token.
export class Refusal extends Error {
  constructor(message, {field, exit = 1} = {}) {
    super(message);
    this.name = 'Refusal';
    this.field = field;
    this.exit = exit;
  }
}
