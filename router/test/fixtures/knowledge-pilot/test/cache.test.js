test('rejects ttl above maximum', () => expect(validTTL(3601)).toBe(false));
