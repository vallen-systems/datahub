import React, { useState } from 'react';
import { Combobox, type ComboboxOption } from '@grafana/ui';

type Props = {
  options: Array<ComboboxOption<string>>;
  placeholder: string;
  onAdd: (value: string) => void;
};

/** A Combobox that holds no value: each pick calls `onAdd` and empties it again. Nothing to add, nothing shown. */
export function AddCombobox({ options, placeholder, onAdd }: Props) {
  // A fresh mount per pick: a reused Combobox keeps showing the pick.
  const [picks, setPicks] = useState(0);
  if (options.length === 0) {
    return null;
  }
  return (
    <Combobox
      key={picks}
      width={20}
      options={options}
      value={null}
      onChange={(opt) => {
        setPicks(picks + 1);
        onAdd(opt.value);
      }}
      placeholder={placeholder}
    />
  );
}
