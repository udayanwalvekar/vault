// The categories Vault starts with. Data only: a category is a name and its fields, and nothing in the program knows a
// category by name. The owner's own categories (vault categories add) live in the vault folder and are read with these;
// a category here can gain fields there. type: text (typed as saved), number (typed as letters and digits only), date,
// month (a card's expiry). hidden: typed twice at the owner's prompt and never shown. pays: its items can pay, so the
// vault takes a second look before a button is pressed while one of them is in a form.
export const STARTER = [
  { name: 'Document', fields: [{ name: 'number', type: 'number', hidden: true }] },
  { name: 'Card', pays: true, fields: [{ name: 'number', type: 'number', hidden: true }, { name: 'expiry', type: 'month' }, { name: 'security code', type: 'number', hidden: true }, { name: 'name on card', type: 'text' }] },
  { name: 'Address', fields: [{ name: 'full name', type: 'text' }, { name: 'phone', type: 'number' }, { name: 'line 1', type: 'text' }, { name: 'line 2', type: 'text' }, { name: 'landmark', type: 'text' },
    { name: 'city', type: 'text' }, { name: 'state', type: 'text' }, { name: 'PIN code', type: 'number' }, { name: 'country', type: 'text' }] },
  { name: 'Bank account', fields: [{ name: 'account number', type: 'number', hidden: true }, { name: 'IFSC', type: 'number' }, { name: 'account holder', type: 'text' }, { name: 'bank', type: 'text' }, { name: 'branch', type: 'text' }] },
  { name: 'Personal details', fields: [{ name: 'full name', type: 'text' }, { name: 'first name', type: 'text' }, { name: 'last name', type: 'text' }, { name: 'father\'s name', type: 'text' }, { name: 'date of birth', type: 'date' },
    { name: 'gender', type: 'text' }, { name: 'phone', type: 'number' }, { name: 'email', type: 'text' }] },
];
export const TYPES = ['text', 'number', 'date', 'month'];
