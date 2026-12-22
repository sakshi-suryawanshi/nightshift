export interface UserRecord {
  id: number;
  name: string;
  address: { city: string };
}

// Stored as JSON, like a real datastore would hand it back. Users 7 and 12 were imported
// without an address, which the UserRecord type does not admit.
const USERS_JSON = JSON.stringify([
  { id: 1, name: "Ada", address: { city: "London" } },
  { id: 2, name: "Alan", address: { city: "Manchester" } },
  { id: 3, name: "Edsger", address: { city: "Austin" } },
  { id: 4, name: "Barbara", address: { city: "Boston" } },
  { id: 5, name: "Donald", address: { city: "Stanford" } },
  { id: 6, name: "Margaret", address: { city: "Cambridge" } },
  { id: 7, name: "Grace" },
  { id: 8, name: "Linus", address: { city: "Helsinki" } },
  { id: 9, name: "Ken", address: { city: "Murray Hill" } },
  { id: 10, name: "Dennis", address: { city: "Berkeley" } },
  { id: 11, name: "Guido", address: { city: "Amsterdam" } },
  { id: 12, name: "Brian" }
]);

export function loadUsers(): UserRecord[] {
  return JSON.parse(USERS_JSON) as UserRecord[];
}
