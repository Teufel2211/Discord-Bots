const test = require('node:test');
const assert = require('node:assert/strict');
const { commands, isAllowed } = require('../src/commands');

const OPTION_TYPES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

function validateOptions(options, location) {
  assert.ok(Array.isArray(options), location + ': options müssen ein Array sein.');
  assert.ok(options.length <= 25, location + ': maximal 25 Optionen erlaubt.');
  const names = new Set();
  let optionalSeen = false;

  for (const option of options) {
    assert.match(option.name, /^[a-z0-9_-]{1,32}$/, location + ': ungültiger Optionsname.');
    assert.ok(!names.has(option.name), location + ': doppelte Option ' + option.name);
    names.add(option.name);
    assert.ok(OPTION_TYPES.has(option.type), location + '/' + option.name + ': ungültiger Discord-Optionstyp.');
    assert.ok(typeof option.description === 'string' && option.description.length >= 1 && option.description.length <= 100,
      location + '/' + option.name + ': Beschreibung muss 1–100 Zeichen lang sein.');

    if (option.required) {
      assert.equal(optionalSeen, false, location + ': Pflichtoptionen müssen vor optionalen Optionen stehen.');
    } else {
      optionalSeen = true;
    }

    if (option.options) {
      assert.ok(option.type === 1 || option.type === 2, location + '/' + option.name + ': nur Subcommands/Groups dürfen Unteroptionen besitzen.');
      validateOptions(option.options, location + '/' + option.name);
    }
    if (option.choices) {
      assert.ok(option.choices.length <= 25, location + '/' + option.name + ': maximal 25 Auswahlmöglichkeiten erlaubt.');
      assert.ok([3, 4, 10].includes(option.type), location + '/' + option.name + ': Choices nur für String/Integer/Number.');
      const values = option.choices.map(choice => String(choice.value));
      assert.equal(new Set(values).size, values.length, location + '/' + option.name + ': doppelte Choice-Werte.');
      for (const choice of option.choices) {
        assert.ok(choice.name.length >= 1 && choice.name.length <= 100, location + '/' + option.name + ': ungültiger Choice-Name.');
      }
    }
    if (option.min_value !== undefined && option.max_value !== undefined) {
      assert.ok(option.min_value <= option.max_value, location + '/' + option.name + ': min_value ist größer als max_value.');
    }
  }
}

test('Command-Registry ist vorhanden und nicht leer', () => {
  assert.ok(Array.isArray(commands));
  assert.ok(commands.length > 0);
});

test('Alle Slash-Commands besitzen eindeutige, gültige Namen und Beschreibungen', () => {
  const names = commands.map(command => command.name);
  assert.equal(new Set(names).size, names.length, 'Command-Namen müssen eindeutig sein.');
  for (const command of commands) {
    assert.match(command.name, /^[a-z0-9_-]{1,32}$/);
    assert.ok(typeof command.description === 'string' && command.description.length >= 1 && command.description.length <= 100,
      '/' + command.name + ': ungültige Beschreibung.');
  }
});

for (const command of commands) {
  test('Schema /' + command.name, () => {
    if (command.options) validateOptions(command.options, '/' + command.name);
  });
}

test('Berechtigungsprüfung erlaubt Administratoren', () => {
  const interaction = {
    commandName: 'server-backup',
    memberPermissions: { has: () => true }
  };
  assert.equal(isAllowed(interaction, { permissions: {} }), true);
});

test('Berechtigungsprüfung erlaubt konfigurierte Rollen', () => {
  const interaction = {
    commandName: 'server-backup',
    memberPermissions: { has: () => false },
    member: { roles: { cache: { has: id => id === 'role-123' } } }
  };
  assert.equal(isAllowed(interaction, { permissions: { 'server-backup': ['role-123'] } }), true);
});

test('Berechtigungsprüfung verweigert nicht konfigurierte Rollen', () => {
  const interaction = {
    commandName: 'server-backup',
    memberPermissions: { has: () => false },
    member: { roles: { cache: { has: () => false } } }
  };
  assert.equal(isAllowed(interaction, { permissions: { 'server-backup': ['role-123'] } }), false);
});
