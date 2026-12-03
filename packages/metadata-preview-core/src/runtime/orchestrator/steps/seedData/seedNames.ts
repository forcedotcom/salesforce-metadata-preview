/** An API name: letters, digits, underscores; `ns__Obj__c` is fine. Anything else is not an object/field. */
export const isApiName = (name: string): boolean => /^[A-Za-z][A-Za-z0-9_]*$/.test(name);
