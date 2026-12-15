import { ThemeProvider } from '@mui/material/styles';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createAppTheme } from '../../theme.js';
import { PeopleGrid } from './PeopleGrid.js';

const theme = createAppTheme('light');
const cards = (count: number) => Array.from({ length: count }, (_, index) => (
  <button key={index} className="people-card" type="button">{`Person ${index}`}</button>
));

describe('PeopleGrid', () => {
  it('keeps small grids in natural flow and excludes empty trailing entries', () => {
    render(<ThemeProvider theme={theme}><PeopleGrid>{[...cards(4), null]}</PeopleGrid></ThemeProvider>);
    expect(screen.getAllByRole('button')).toHaveLength(4);
    expect(screen.getByTestId('people-grid').style.height).toBe('');
    expect(screen.getByTestId('people-grid').children).toHaveLength(4);
  });

  it('mounts only visible rows and overscan, preserving a focused card while scrolling', () => {
    render(<ThemeProvider theme={theme}><PeopleGrid>{cards(1_200)}</PeopleGrid></ThemeProvider>);
    const grid = screen.getByTestId('people-grid');
    expect(screen.getAllByRole('button').length).toBeLessThan(80);
    fireEvent.focus(screen.getByRole('button', { name: 'Person 0' }));
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -100_000, 800, 70_000));
    fireEvent.scroll(window);
    expect(screen.getByRole('button', { name: 'Person 1199' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Person 0' })).toBeDefined();
    expect(screen.getAllByRole('button').length).toBeLessThan(80);
    expect(screen.queryByRole('button', { name: 'Person 600' })).toBeNull();
  });
});
