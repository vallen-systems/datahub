import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { NumberInput } from './number-input';

const setup = (props: Partial<React.ComponentProps<typeof NumberInput>> = {}) => {
  const onChange = jest.fn();
  const value = props.value ?? 0;
  const view = render(<NumberInput value={value} onChange={onChange} {...props} />);
  return { onChange, view, input: view.getByDisplayValue(String(value)) };
};

describe('NumberInput', () => {
  test('commits on blur, never per keystroke', () => {
    const { onChange, input } = setup();
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.change(input, { target: { value: '50' } });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(50);
  });

  test('commits on Enter', () => {
    const { onChange, input } = setup();
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(7);
  });

  test('clamps to the allowed range', () => {
    const { onChange, input } = setup({ min: 1, max: 10 });
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(10);
  });

  test('reverts a non-finite draft rather than clamping it', () => {
    const { onChange, input } = setup({ value: 5, max: 10 });
    fireEvent.change(input, { target: { value: '1e400' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('5');
  });

  test('reverts a draft the caller rejects', () => {
    const { onChange, input } = setup({ value: 5, valid: (n) => n > 0 });
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('5');
  });

  test('is a no-op when the value did not change', () => {
    const { onChange, input } = setup();
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('reverts an emptied input that has nothing to clear', () => {
    const { onChange, input } = setup({ value: 5 });
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('5');
  });

  test('clears an emptied input where the setting has an "auto"', () => {
    const onClear = jest.fn();
    const { onChange, input } = setup({ value: 5, onClear });
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(onClear).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  test('re-syncs the draft when the committed value changes elsewhere', () => {
    const { view } = setup();
    view.rerender(<NumberInput value={42} onChange={jest.fn()} />);
    expect(view.getByDisplayValue('42')).toBeTruthy();
  });
});
